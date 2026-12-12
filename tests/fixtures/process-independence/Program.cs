using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;

var mode = Environment.GetEnvironmentVariable("NX_FIXTURE_MODE") ??
    (Path.GetFileName(Environment.ProcessPath ?? "pz-fixture").StartsWith("enshrouded", StringComparison.OrdinalIgnoreCase)
        ? "ensh"
        : "pz");
if (mode == "ensh")
{
    NativeConsole.AllocConsole();
    NativeConsole.ShowWindow(NativeConsole.GetConsoleWindow(), 0);
}
var root = Environment.GetEnvironmentVariable("NX_FIXTURE_ROOT") ?? Path.Combine(AppContext.BaseDirectory, "data", mode);
Directory.CreateDirectory(root);
using var stopping = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    File.AppendAllText(Path.Combine(root, "signal.log"), "Console.CancelKeyPress\n");
    try { Save(); }
    catch (Exception error) { File.AppendAllText(Path.Combine(root, "signal.log"), error + "\n"); }
    stopping.Cancel();
};
void Save() => File.WriteAllText(Path.Combine(root, mode + ".save-marker"), DateTimeOffset.UtcNow.ToString("O"));

if (mode == "pz") await RunPz(); else await RunEnsh();

async Task RunPz()
{
    using var udp = new UdpClient(new IPEndPoint(IPAddress.Loopback, 41991));
    using var tcp = new TcpListener(IPAddress.Loopback, 41993);
    tcp.Start();
    var accept = Task.Run(async () =>
    {
        while (!stopping.IsCancellationRequested)
        {
            TcpClient client;
            try { client = await tcp.AcceptTcpClientAsync(stopping.Token); } catch { break; }
            _ = Task.Run(async () => await HandleRcon(client));
        }
    });
    try { await Task.Delay(Timeout.Infinite, stopping.Token); } catch (OperationCanceledException) { }
    tcp.Stop();
    try { await accept; } catch { }
}

async Task HandleRcon(TcpClient client)
{
    using (client)
    {
        var stream = client.GetStream();
        while (client.Connected && !stopping.IsCancellationRequested)
        {
            var header = new byte[4];
            try { await stream.ReadExactlyAsync(header); } catch { return; }
            var size = BitConverter.ToInt32(header);
            if (size < 10 || size > 4096) return;
            var packet = new byte[size];
            try { await stream.ReadExactlyAsync(packet); } catch { return; }
            var id = BitConverter.ToInt32(packet, 0);
            var type = BitConverter.ToInt32(packet, 4);
            var command = Encoding.UTF8.GetString(packet, 8, size - 10);
            if (type == 3) { await Reply(stream, id, 2, ""); continue; }
            var response = command switch
            {
                "players" => "Players connected (0):",
                "save" => SaveAndReply(),
                "quit" => QuitAndReply(),
                _ => "OK"
            };
            await Reply(stream, id, 0, response);
        }
    }
}
string SaveAndReply() { Save(); return "Saved"; }
string QuitAndReply() { Save(); stopping.Cancel(); return "Shutting down"; }
static async Task Reply(NetworkStream stream, int id, int type, string body)
{
    var text = Encoding.UTF8.GetBytes(body + "\0\0");
    var packet = new byte[4 + 4 + 4 + text.Length];
    BitConverter.GetBytes(packet.Length - 4).CopyTo(packet, 0);
    BitConverter.GetBytes(id).CopyTo(packet, 4);
    BitConverter.GetBytes(type).CopyTo(packet, 8);
    text.CopyTo(packet, 12);
    await stream.WriteAsync(packet);
}

async Task RunEnsh()
{
    using var udp = new UdpClient(new IPEndPoint(IPAddress.Loopback, 41992));
    File.AppendAllText(Path.Combine(root, "fixture.log"), "HostOnline\n");
    while (!stopping.IsCancellationRequested)
    {
        var receive = udp.ReceiveAsync(stopping.Token).AsTask();
        var completed = await Task.WhenAny(receive, Task.Delay(Timeout.Infinite, stopping.Token));
        if (stopping.IsCancellationRequested) break;
        var datagram = await receive;
        var request = datagram.Buffer;
        byte[] response;
        if (request.Length >= 5 && request[4] == 0x54)
        {
            response = new byte[] { 255, 255, 255, 255, 0x49, 17 }
                .Concat(Encoding.UTF8.GetBytes("Enshrouded Fixture\0map\0enshrouded\0Enshrouded\0"))
                .Concat(new byte[] { 0xFF, 0xFF, 0, 8, 0 }).ToArray();
        }
        else if (request.Length >= 5 && request[4] == 0x55)
            response = new byte[] { 255, 255, 255, 255, 0x44, 0 };
        else continue;
        await udp.SendAsync(response, datagram.RemoteEndPoint);
    }
    Save();
}

static class NativeConsole
{
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool AllocConsole();
    [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll", SetLastError = true)] public static extern bool ShowWindow(IntPtr window, int command);
}
