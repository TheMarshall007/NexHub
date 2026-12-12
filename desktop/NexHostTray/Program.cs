using System.Diagnostics;
using System.Text.Json;
using System.Windows.Forms;

namespace NexHostTray;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        using var mutex = new Mutex(initiallyOwned: true, name: @"Local\NexHostTray", out var createdNew);
        if (!createdNew)
        {
            MessageBox.Show("O NexHost já está na bandeja do sistema.", "NexHost", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        ApplicationConfiguration.Initialize();
        var projectRoot = args.Length > 0 ? Path.GetFullPath(args[0]) : Environment.CurrentDirectory;
        Application.Run(new TrayApplicationContext(projectRoot));
    }
}

internal sealed class TrayApplicationContext : ApplicationContext
{
    private readonly string _projectRoot;
    private readonly NotifyIcon _icon;
    private readonly ToolStripMenuItem _statusItem;
    private readonly ToolStripMenuItem _openItem;
    private readonly ToolStripMenuItem _stopItem;
    private readonly System.Windows.Forms.Timer _statusTimer;
    private readonly System.Windows.Forms.Timer _startupTimer;
    private int _busy;

    public TrayApplicationContext(string projectRoot)
    {
        _projectRoot = projectRoot;
        var menu = new ContextMenuStrip();
        _statusItem = new ToolStripMenuItem("Verificando NexHost...") { Enabled = false };
        _openItem = new ToolStripMenuItem("Iniciar NexHost e abrir painel", null, async (_, _) => await OpenPanelAsync());
        _stopItem = new ToolStripMenuItem("Desligar NexHost", null, async (_, _) => await StopNexHostAsync());
        var exitItem = new ToolStripMenuItem("Sair da bandeja (NexHost continua ativo)", null, (_, _) => ExitTray());

        menu.Items.Add(_statusItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(_openItem);
        menu.Items.Add(_stopItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(exitItem);
        menu.Opening += (_, _) => RefreshStatus();

        _icon = new NotifyIcon
        {
            Icon = System.Drawing.SystemIcons.Application,
            Text = "NexHost",
            ContextMenuStrip = menu,
            Visible = true,
        };
        _icon.MouseDoubleClick += async (_, e) =>
        {
            if (e.Button == MouseButtons.Left) await OpenPanelAsync();
        };

        _statusTimer = new System.Windows.Forms.Timer { Interval = 3000 };
        _statusTimer.Tick += (_, _) => RefreshStatus();
        _statusTimer.Start();
        _startupTimer = new System.Windows.Forms.Timer { Interval = 100 };
        _startupTimer.Tick += async (_, _) =>
        {
            _startupTimer.Stop();
            await OpenPanelAsync();
        };
        _startupTimer.Start();
        RefreshStatus();
    }

    private async Task OpenPanelAsync()
    {
        if (Interlocked.Exchange(ref _busy, 1) != 0) return;
        _openItem.Enabled = false;
        try
        {
            var result = await RunPowerShellAsync(Path.Combine(_projectRoot, "scripts", "open-nexhost.ps1"));
            if (result.ExitCode != 0)
            {
                var details = string.IsNullOrWhiteSpace(result.Output) ? "Confira os logs em data\\logs." : result.Output.Trim();
                MessageBox.Show(details, "Não foi possível abrir o NexHost", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            else
            {
                _icon.ShowBalloonTip(2500, "NexHost", "Painel aberto. O NexHost está na bandeja do sistema.", ToolTipIcon.Info);
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Falha ao iniciar o NexHost", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            Interlocked.Exchange(ref _busy, 0);
            _openItem.Enabled = true;
            RefreshStatus();
        }
    }

    private async Task StopNexHostAsync()
    {
        if (!IsNexHostRunning() || Interlocked.Exchange(ref _busy, 1) != 0) return;

        var answer = MessageBox.Show(
            "O bot e o painel NexHost serão encerrados. Os servidores de jogo continuarão rodando. Deseja continuar?",
            "Desligar NexHost",
            MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning);
        if (answer != DialogResult.Yes)
        {
            Interlocked.Exchange(ref _busy, 0);
            return;
        }

        _stopItem.Enabled = false;
        try
        {
            var result = await RunPowerShellAsync(Path.Combine(_projectRoot, "scripts", "stop.ps1"), "-ConfirmedFromTray");
            if (result.ExitCode != 0)
            {
                var details = string.IsNullOrWhiteSpace(result.Output) ? "O NexHost não foi encerrado." : result.Output.Trim();
                MessageBox.Show(details, "Falha ao desligar o NexHost", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            else
            {
                _icon.ShowBalloonTip(3500, "NexHost desligado", "Os servidores de jogo continuam rodando.", ToolTipIcon.Info);
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Falha ao desligar o NexHost", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            Interlocked.Exchange(ref _busy, 0);
            _stopItem.Enabled = true;
            RefreshStatus();
        }
    }

    private async Task<ScriptResult> RunPowerShellAsync(string scriptPath, params string[] arguments)
    {
        if (!File.Exists(scriptPath)) throw new FileNotFoundException("Script de controle não encontrado.", scriptPath);

        var start = new ProcessStartInfo
        {
            FileName = "powershell.exe",
            WorkingDirectory = _projectRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        start.ArgumentList.Add("-NoProfile");
        start.ArgumentList.Add("-ExecutionPolicy");
        start.ArgumentList.Add("Bypass");
        start.ArgumentList.Add("-File");
        start.ArgumentList.Add(scriptPath);
        foreach (var argument in arguments) start.ArgumentList.Add(argument);

        using var process = new Process { StartInfo = start };
        if (!process.Start()) throw new InvalidOperationException("Não foi possível iniciar o script do NexHost.");
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync();
        var output = string.Join(Environment.NewLine, new[] { await stdout, await stderr }.Where(text => !string.IsNullOrWhiteSpace(text)));
        return new ScriptResult(process.ExitCode, output);
    }

    private bool IsNexHostRunning()
    {
        try
        {
            var pidFile = Path.Combine(_projectRoot, "data", "serverdock.pid");
            if (!File.Exists(pidFile)) return false;
            using var document = JsonDocument.Parse(File.ReadAllText(pidFile));
            if (!document.RootElement.TryGetProperty("pid", out var pidElement) || !pidElement.TryGetInt32(out var pid))
                return false;
            using var process = Process.GetProcessById(pid);
            return !process.HasExited;
        }
        catch
        {
            return false;
        }
    }

    private void RefreshStatus()
    {
        var running = IsNexHostRunning();
        _statusItem.Text = running ? "NexHost está ativo" : "NexHost está desligado";
        _stopItem.Enabled = running && Volatile.Read(ref _busy) == 0;
        _openItem.Enabled = Volatile.Read(ref _busy) == 0;
        _icon.Text = running ? "NexHost - ativo" : "NexHost - desligado";
    }

    private void ExitTray()
    {
        _statusTimer.Stop();
        _icon.Visible = false;
        _icon.Dispose();
        ExitThread();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _statusTimer.Dispose();
            _startupTimer.Dispose();
            _icon.Dispose();
        }
        base.Dispose(disposing);
    }

    private sealed record ScriptResult(int ExitCode, string Output);
}
