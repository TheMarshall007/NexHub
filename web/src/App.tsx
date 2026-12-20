import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Activity,
  Archive,
  Bell,
  ArrowDownToLine,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleHelp,
  Clock3,
  Command,
  Cpu,
  Database,
  Edit3,
  FileClock,
  FolderPlus,
  Gamepad2,
  Gauge,
  HardDrive,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  Moon,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Settings2,
  ShieldCheck,
  Sun,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { serverConfigSchema, type ServerConfig } from "../../src/domain/server.js";
import { parseEnshroudedConfig } from "../../src/adapters/enshrouded-config.js";
import { formatDuration, getProgressTiming } from "../../src/domain/progress-timing.js";
import {
  api,
  authStatus,
  login,
  logout,
  ApiError,
  type BackupProfileState,
  type BackupProgress,
  type BackupSummary,
  type NotificationItem,
  type Overview,
  type ReminderItem,
  type ServerItem,
} from "./api";
import { groupBackupsByProfile } from "./backup-groups";

type Page = "overview" | "servers" | "settings" | "discord" | "notifications" | "logs";
type FormInput = z.input<typeof serverConfigSchema>;

const nav: { id: Page; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "Visão geral", icon: LayoutDashboard },
  { id: "servers", label: "Servidores", icon: Server },
  { id: "settings", label: "Configurações", icon: Settings2 },
  { id: "discord", label: "Discord", icon: Gamepad2 },
  { id: "notifications", label: "Notificações", icon: Bell },
  { id: "logs", label: "Logs e auditoria", icon: FileClock },
];

function formatMb(value: number): string {
  return value >= 1024 ? `${(value / 1024).toFixed(1)} GB` : `${value} MB`;
}

function formatBytes(value: number): string {
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(value / 1024))} KB`;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  return days ? `${days}d ${hours}h` : `${hours}h ${Math.floor((seconds % 3600) / 60)}m`;
}

function statusClass(state: string): string {
  if (["ONLINE", "RUNNING"].includes(state)) return "status status-good";
  if (["STARTING", "STOPPING", "RESTARTING"].includes(state)) return "status status-warn";
  if (["ERROR", "UNKNOWN"].includes(state)) return "status status-bad";
  if (state === "MAINTENANCE") return "status status-maintenance";
  return "status status-idle";
}

function Button({
  className = "",
  variant = "secondary",
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  return (
    <button className={`button button-${variant} ${className}`} {...props}>
      {children}
    </button>
  );
}

function LoginScreen({ onLogin }: { onLogin: () => Promise<void> }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await login(token);
      await onLogin();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível entrar.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="login-shell">
      <div className="login-card">
        <div className="brand-mark large">
          <img src="/nexhost-mark.png" alt="" aria-hidden="true" />
        </div>
        <p className="eyebrow">ADMINISTRAÇÃO LOCAL</p>
        <h1>Bem-vindo ao NexHost</h1>
        <p className="muted">Acesse o painel com o token administrativo exibido no primeiro início do aplicativo.</p>
        <form onSubmit={(event) => void submit(event)} className="stack gap-16">
          <label className="field-label">
            Token local
            <input
              autoComplete="current-password"
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="Cole o token salvo em local seguro"
              required
            />
          </label>
          {error && <div className="inline-error">{error}</div>}
          <Button variant="primary" disabled={busy || token.length < 32}>
            {busy ? "Validando…" : "Entrar no painel"}
            <ArrowUpRight size={16} />
          </Button>
        </form>
        <div className="secure-note">
          <ShieldCheck size={16} /> Este painel aceita conexões apenas deste computador.
        </div>
      </div>
    </main>
  );
}

function MetricCard({
  label,
  value,
  detail,
  icon: Icon,
  progress,
  tone = "blue",
}: {
  label: string;
  value: string;
  detail: string;
  icon: typeof Cpu;
  progress?: number;
  tone?: string;
}) {
  return (
    <section className="metric-card">
      <div className={`metric-icon tone-${tone}`}>
        <Icon size={18} />
      </div>
      <div className="metric-label">{label}</div>
      <div className="metric-value">{value}</div>
      <div className="metric-detail">{detail}</div>
      {progress !== undefined && (
        <div className="progress">
          <span style={{ width: `${Math.min(100, Math.max(0, progress))}%` }} />
        </div>
      )}
    </section>
  );
}

function BackupProgressStatus({ progress }: { progress: BackupProgress }) {
  const timing = getProgressTiming(progress);
  const action = progress.action === "backup" ? "backup" : "restauração";
  const files =
    progress.totalFiles > 0
      ? ` · ${progress.filesCompleted.toLocaleString("pt-BR")}/${progress.totalFiles.toLocaleString("pt-BR")} arquivos`
      : "";
  const eta =
    timing.estimatedRemainingSeconds === undefined
      ? ""
      : ` · estimativa de ${formatDuration(timing.estimatedRemainingSeconds)} restantes`;
  return (
    <div className="backup-progress-blocker" role="status" aria-live="polite">
      <strong>
        Início bloqueado enquanto o {action} de {progress.profileName} está em andamento.
      </strong>
      <progress max={100} value={progress.percent} aria-label={`Progresso do ${action}`} />
      <small>
        {progress.message ?? progress.stage} · {progress.percent}%{files} · decorrido{" "}
        {formatDuration(timing.elapsedSeconds)}
        {eta}
      </small>
      <small>Esta tentativa não foi enfileirada. Tente iniciar novamente após a conclusão.</small>
    </div>
  );
}

function ServerCard({
  server,
  onAction,
  onEdit,
  onRemove,
  onPlayers,
  onMaintenance,
  progress,
  onManageBackups,
  busy,
}: {
  server: ServerItem;
  onAction: (id: string, action: "start" | "stop" | "restart", profileId?: string) => void;
  onEdit: (server: ServerItem) => void;
  onRemove: (server: ServerItem) => void;
  onPlayers: (server: ServerItem) => void;
  onMaintenance: (server: ServerItem) => void;
  progress?: BackupProgress;
  onManageBackups: (server: ServerItem) => void;
  busy: boolean;
}) {
  const [selectedProfileId, setSelectedProfileId] = useState(server.profiles[0]?.id ?? `default-${server.id}`);
  const canStart =
    server.enabled &&
    ["OFFLINE", "ERROR", "UNKNOWN"].includes(server.state) &&
    !server.maintenance.enabled &&
    server.startBlockers.length === 0 &&
    !progress;
  const canStop = server.managed && server.supportsShutdown && ["RUNNING", "ONLINE"].includes(server.state);
  return (
    <article className="server-card">
      <div className="server-card-head">
        <div className="game-icon">
          <Gamepad2 size={19} />
        </div>
        <div className="server-name-wrap">
          <h3>{server.name}</h3>
          <p>
            {server.game} <span>·</span>{" "}
            {server.adapter === "project-zomboid"
              ? "Project Zomboid"
              : server.adapter === "enshrouded"
                ? "Enshrouded"
                : "Genérico"}
          </p>
        </div>
        <span className={statusClass(server.state)}>
          <i />
          {server.state}
        </span>
      </div>
      <div className="server-details">
        <div>
          <span>Conexão</span>
          <strong>
            {server.publicHost ?? server.host}
            {server.gamePort ? `:${server.gamePort}/${server.gameProtocol.toUpperCase()}` : " · não definida"}
          </strong>
        </div>
        <div>
          <span>RAM estimada</span>
          <strong>{formatMb(server.estimatedRamMb)}</strong>
          {server.startResources && (
            <small>
              {formatMb(server.startResources.freeMemoryMb)} livres ·{" "}
              {formatMb(server.startResources.reservedForStartupMb)} em inicializações · mínimo livre{" "}
              {formatMb(server.startResources.minimumFreeMemoryMb)}
            </small>
          )}
        </div>
        <div>
          <span>Processo</span>
          <strong>
            {server.managed
              ? `Gerenciado${server.activeProfileName ? ` · ${server.activeProfileName}` : ""}`
              : "Não vinculado"}
          </strong>
        </div>
      </div>
      {server.maintenance.enabled && (
        <div className="maintenance-banner">
          <ShieldCheck size={14} /> Manutenção
          {server.maintenance.reason ? ` · ${server.maintenance.reason}` : " ativa"}
        </div>
      )}
      {server.profiles.length > 1 && (
        <label className="field-label launch-profile-select">
          Mundo para iniciar
          <select
            value={selectedProfileId}
            onChange={(event) => setSelectedProfileId(event.target.value)}
            disabled={busy}
          >
            {server.profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="server-card-footer">
        <Button
          variant="primary"
          disabled={!canStart || busy}
          onClick={() => onAction(server.id, "start", selectedProfileId)}
        >
          <ArrowUpRight size={15} /> Iniciar
        </Button>
        <Button disabled={!canStop || busy} onClick={() => onAction(server.id, "stop")}>
          <ArrowDownToLine size={15} /> Desligar
        </Button>
        <button className="icon-button" title="Consultar jogadores" onClick={() => onPlayers(server)}>
          <Users size={17} />
        </button>
        <button className="icon-button" title="Editar" onClick={() => onEdit(server)}>
          <Edit3 size={16} />
        </button>
        <button className="icon-button danger-quiet" title="Remover cadastro" onClick={() => onRemove(server)}>
          <Trash2 size={16} />
        </button>
      </div>
      <div className="backup-tools">
        <Button onClick={() => onManageBackups(server)}>
          <Archive size={14} /> Gerenciar backups
        </Button>
        {progress && <span role="status">Operação em andamento · {progress.percent}%</span>}
      </div>
      {progress && <BackupProgressStatus progress={progress} />}
      {server.startBlockers.length > 0 && (
        <div className="card-hint start-blockers" role="status">
          <CircleHelp size={14} />
          <span>{server.startBlockers.join(" ")}</span>
        </div>
      )}
      {server.state === "UNKNOWN" && (
        <p className="card-hint">
          <CircleHelp size={14} /> Processo e portas serao verificados novamente antes de iniciar.
        </p>
      )}
      <button
        className="maintenance-link"
        disabled={server.managed || !["OFFLINE", "MAINTENANCE"].includes(server.state)}
        onClick={() => onMaintenance(server)}
      >
        {server.maintenance.enabled ? "Sair da manutenção" : "Configurar manutenção"}
        <ChevronRight size={14} />
      </button>
    </article>
  );
}

function BackupManagerModal({
  server,
  backups,
  progress,
  busy,
  loading,
  error,
  onClose,
  onCreate,
  onRestore,
  onRename,
  onPin,
  onDelete,
  policies,
  onSavePolicy,
  onResetCooldown,
}: {
  server: ServerItem;
  backups: BackupSummary[];
  progress?: BackupProgress;
  busy: boolean;
  loading: boolean;
  error?: string;
  onClose: () => void;
  onCreate: (profileId: string, displayName: string | null) => void;
  onRestore: (backup: BackupSummary, createSafetyBackup: boolean) => void;
  onRename: (backup: BackupSummary, displayName: string | null) => void;
  onPin: (backup: BackupSummary, pinned: boolean) => void;
  onDelete: (backup: BackupSummary) => void;
  policies: BackupProfileState[];
  onSavePolicy: (profileId: string, policy: { maxBackups: number; intervalHours: number }) => void;
  onResetCooldown: (profileId: string) => void;
}) {
  const [creatingProfileId, setCreatingProfileId] = useState<string>();
  const [createName, setCreateName] = useState("");
  const [renamingBackupId, setRenamingBackupId] = useState<string>();
  const [renameName, setRenameName] = useState("");
  const [restoreChoice, setRestoreChoice] = useState<{ backup: BackupSummary; createSafetyBackup: boolean }>();
  const offline = server.state === "OFFLINE" && !server.managed;
  const backupGroups = groupBackupsByProfile(server.profiles, backups);
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="backup-manager-modal" role="dialog" aria-modal="true" aria-labelledby="backup-manager-title">
        <div className="modal-head">
          <div>
            <p className="eyebrow">BACKUPS LOCAIS · {backups.length} CÓPIAS</p>
            <h2 id="backup-manager-title">{server.name}</h2>
            <p className="muted">Histórico separado por mundo. Os arquivos permanecem neste computador.</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Fechar">
            <X size={20} />
          </button>
        </div>
        {!offline && (
          <div className="backup-notice" role="status">
            Para criar ou restaurar uma cópia, o servidor precisa estar confirmado OFFLINE. Estado atual: {server.state}
            .
          </div>
        )}
        {error && <div className="inline-error">{error}</div>}
        {restoreChoice && (
          <section className="backup-restore-confirm" role="alertdialog" aria-label="Confirmar restauração">
            <strong>Restaurar {restoreChoice.backup.displayName || restoreChoice.backup.profileName}?</strong>
            <label>
              <input
                type="checkbox"
                checked={restoreChoice.createSafetyBackup}
                onChange={(event) =>
                  setRestoreChoice({ ...restoreChoice, createSafetyBackup: event.currentTarget.checked })
                }
              />
              Criar cópia de segurança do save atual antes de restaurar
            </label>
            {!restoreChoice.createSafetyBackup && (
              <p>Sem essa cópia, não será possível desfazer a restauração concluída sem outro backup.</p>
            )}
            <div className="backup-inline-actions">
              <Button disabled={busy} onClick={() => setRestoreChoice(undefined)}>
                Cancelar
              </Button>
              <Button
                disabled={!offline || busy || Boolean(progress)}
                onClick={() => {
                  onRestore(restoreChoice.backup, restoreChoice.createSafetyBackup);
                  setRestoreChoice(undefined);
                }}
              >
                <RotateCcw size={13} /> Restaurar
              </Button>
            </div>
          </section>
        )}
        {loading ? (
          <p className="empty-inline">Carregando backups…</p>
        ) : (
          <div className="backup-profile-list">
            {backupGroups.map(({ profile, backups: profileBackups }) => {
              const profileProgress = progress?.profileId === profile.id ? progress : undefined;
              const policy = policies.find((item) => item.profileId === profile.id) ?? {
                profileId: profile.id,
                maxBackups: 2,
                intervalHours: 6,
                cooldownRemainingMs: 0,
                cooldownBypassAvailable: false,
              };
              return (
                <section className="backup-profile-group" key={profile.id}>
                  <div className="backup-profile-head">
                    <div>
                      <h3>{profile.name}</h3>
                      <small>
                        {profileBackups.length} backup{profileBackups.length === 1 ? "" : "s"}
                        {profileBackups.some((backup) => backup.pinned) &&
                          ` · ${profileBackups.filter((backup) => backup.pinned).length} fixado(s), fora do limite`}
                      </small>
                      {profile.restoreOrigin && (
                        <p className="backup-restore-origin">
                          <strong>Última restauração:</strong> {profile.restoreOrigin.backupName} · cópia de{" "}
                          {new Date(profile.restoreOrigin.backupCreatedAt).toLocaleString("pt-BR")} · restaurada em{" "}
                          {new Date(profile.restoreOrigin.restoredAt).toLocaleString("pt-BR")}
                        </p>
                      )}
                    </div>
                    <Button
                      disabled={!offline || busy || Boolean(progress) || !profile.saveDirectory}
                      onClick={() => {
                        setCreatingProfileId(creatingProfileId === profile.id ? undefined : profile.id);
                        setCreateName("");
                      }}
                    >
                      <Archive size={14} /> Criar backup
                    </Button>
                  </div>
                  {creatingProfileId === profile.id && (
                    <form
                      className="backup-inline-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        onCreate(profile.id, createName.trim() || null);
                        setCreatingProfileId(undefined);
                      }}
                    >
                      <input
                        autoFocus
                        maxLength={80}
                        value={createName}
                        onChange={(event) => setCreateName(event.currentTarget.value)}
                        placeholder="Nome opcional do backup"
                        aria-label="Nome opcional do backup"
                      />
                      <Button disabled={busy || Boolean(progress)}>Criar</Button>
                      <Button type="button" disabled={busy} onClick={() => setCreatingProfileId(undefined)}>
                        Cancelar
                      </Button>
                    </form>
                  )}
                  {!profile.saveDirectory && (
                    <p className="backup-empty">Este mundo não tem diretório de save configurado.</p>
                  )}
                  <BackupPolicyControls
                    policy={policy}
                    disabled={busy || Boolean(progress)}
                    onSave={(value) => onSavePolicy(profile.id, value)}
                    onReset={() => onResetCooldown(profile.id)}
                  />
                  {profileProgress && (
                    <div className="backup-progress" role="status" aria-live="polite">
                      <div>
                        <span>
                          {profileProgress.action === "backup" ? "Backup" : "Restauração"} ·{" "}
                          {profileProgress.message ?? profileProgress.stage}
                        </span>
                        <strong>{profileProgress.percent}%</strong>
                      </div>
                      <progress max={100} value={profileProgress.percent} />
                      {profileProgress.totalFiles > 0 && (
                        <small>
                          {profileProgress.filesCompleted.toLocaleString("pt-BR")} /{" "}
                          {profileProgress.totalFiles.toLocaleString("pt-BR")} arquivos
                        </small>
                      )}
                    </div>
                  )}
                  {profileBackups.length ? (
                    <div className="backup-list">
                      {profileBackups.map((backup) => (
                        <div className="backup-row" key={backup.id}>
                          <span>
                            <strong>
                              {backup.displayName ||
                                (backup.kind === "restore-safety" ? "Cópia de segurança" : "Backup")}
                            </strong>
                            <small>
                              {new Date(backup.createdAt).toLocaleString("pt-BR")} · {formatBytes(backup.sizeBytes)}
                              {backup.kind === "restore-safety" ? " · cópia de segurança" : ""}
                            </small>
                          </span>
                          <div className="backup-row-actions">
                            <Button
                              disabled={busy || Boolean(progress)}
                              onClick={() => {
                                setRenamingBackupId(backup.id);
                                setRenameName(backup.displayName ?? "");
                              }}
                            >
                              Renomear
                            </Button>
                            <Button
                              disabled={busy || Boolean(progress)}
                              onClick={() => onPin(backup, !backup.pinned)}
                              title={backup.pinned ? "Destravar backup" : "Fixar backup fora da retenção"}
                            >
                              {backup.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                              {backup.pinned ? "Destravar" : "Fixar"}
                            </Button>
                            <Button
                              disabled={busy || Boolean(progress) || backup.pinned}
                              onClick={() => onDelete(backup)}
                              title={backup.pinned ? "Destrave antes de excluir" : "Excluir backup"}
                            >
                              <Trash2 size={13} /> Excluir
                            </Button>
                            <Button
                              disabled={!offline || busy || Boolean(progress)}
                              onClick={() => setRestoreChoice({ backup, createSafetyBackup: true })}
                            >
                              <RotateCcw size={13} /> Restaurar
                            </Button>
                          </div>
                          {renamingBackupId === backup.id && (
                            <form
                              className="backup-inline-form backup-rename-form"
                              onSubmit={(event) => {
                                event.preventDefault();
                                onRename(backup, renameName.trim() || null);
                                setRenamingBackupId(undefined);
                              }}
                            >
                              <input
                                autoFocus
                                maxLength={80}
                                value={renameName}
                                onChange={(event) => setRenameName(event.currentTarget.value)}
                                placeholder="Nome personalizado (vazio restaura o nome automático)"
                                aria-label="Novo nome do backup"
                              />
                              <Button disabled={busy}>Salvar</Button>
                              <Button type="button" disabled={busy} onClick={() => setRenamingBackupId(undefined)}>
                                Cancelar
                              </Button>
                            </form>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="backup-empty">Nenhum backup registrado para este mundo.</p>
                  )}
                </section>
              );
            })}
          </div>
        )}
        <p className="backup-restore-note">
          Antes de substituir o mundo, escolha se deseja guardar uma cópia de segurança do save atual.
        </p>
        <Button className="backup-manager-close" onClick={onClose}>
          Fechar
        </Button>
      </section>
    </div>
  );
}

function BackupPolicyControls({
  policy,
  disabled,
  onSave,
  onReset,
}: {
  policy: BackupProfileState;
  disabled: boolean;
  onSave: (value: { maxBackups: number; intervalHours: number }) => void;
  onReset: () => void;
}) {
  const [maxBackups, setMaxBackups] = useState(policy.maxBackups);
  const [intervalHours, setIntervalHours] = useState(policy.intervalHours);
  useEffect(() => {
    setMaxBackups(policy.maxBackups);
    setIntervalHours(policy.intervalHours);
  }, [policy.maxBackups, policy.intervalHours]);
  const remainingHours = Math.ceil(policy.cooldownRemainingMs / 3_600_000);
  return (
    <div className="backup-policy-controls">
      <label>
        Máximo de backups
        <input
          type="number"
          min={2}
          max={50}
          value={maxBackups}
          disabled={disabled}
          onChange={(event) => setMaxBackups(Number(event.target.value))}
        />
      </label>
      <label>
        Intervalo (horas)
        <input
          type="number"
          min={0}
          max={168}
          value={intervalHours}
          disabled={disabled}
          onChange={(event) => setIntervalHours(Number(event.target.value))}
        />
      </label>
      <Button
        disabled={disabled || (maxBackups === policy.maxBackups && intervalHours === policy.intervalHours)}
        onClick={() => onSave({ maxBackups, intervalHours })}
      >
        Salvar limite
      </Button>
      <Button disabled={disabled || policy.cooldownBypassAvailable} onClick={onReset}>
        Liberar backup imediato
      </Button>
      <small>
        {policy.cooldownBypassAvailable
          ? "Um backup imediato já está liberado e só será consumido quando uma cópia terminar."
          : policy.cooldownRemainingMs > 0
            ? `Próximo backup em aproximadamente ${remainingHours} h. Intervalo 0 desativa a espera.`
            : "Backup liberado pelo intervalo atual."}
      </small>
    </div>
  );
}

function ServerForm({ server, onClose, onSaved }: { server?: ServerItem; onClose: () => void; onSaved: () => void }) {
  const [review, setReview] = useState<ServerConfig>();
  const [saving, setSaving] = useState(false);
  const [importError, setImportError] = useState("");
  const [newDefaultProfileId] = useState(() => `profile-${crypto.randomUUID()}`);
  const [argsText, setArgsText] = useState(JSON.stringify(server?.args ?? [], null, 2));
  const [envText, setEnvText] = useState(JSON.stringify(server?.environmentReferences ?? {}, null, 2));
  const form = useForm<FormInput, unknown, ServerConfig>({
    resolver: zodResolver(serverConfigSchema),
    mode: "onChange",
    defaultValues: server
      ? ({
          ...server,
          profiles: server.profiles?.length
            ? server.profiles
            : [
                {
                  id: `default-${server.id}`,
                  name: server.name,
                  executablePath: server.executablePath,
                  workingDirectory: server.workingDirectory,
                  ...(server.saveDirectory ? { saveDirectory: server.saveDirectory } : {}),
                  args: server.args,
                },
              ],
        } as unknown as FormInput)
      : {
          id: "server-01",
          name: "",
          game: "",
          adapter: "generic",
          description: "",
          executablePath: "",
          workingDirectory: "",
          args: [],
          environmentReferences: {},
          shutdownTimeoutSeconds: 30,
          shutdownWarningMinutes: 5,
          startupGraceMinutes: 10,
          host: "127.0.0.1",
          gameProtocol: "tcp",
          estimatedRamMb: 1024,
          startupTimeoutSeconds: 180,
          enabled: true,
          profiles: [
            {
              id: newDefaultProfileId,
              name: "Mundo principal",
              executablePath: "",
              workingDirectory: "",
              args: [],
            },
          ],
        },
  });
  const profileFields = useFieldArray({ control: form.control, name: "profiles" });
  const currentName = form.watch("name");
  const currentId = form.watch("id");
  const currentAdapter = form.watch("adapter");
  const currentGameProtocol =
    form.watch("gameProtocol") ?? (["project-zomboid", "enshrouded"].includes(currentAdapter) ? "udp" : "tcp");
  const autoId = useMemo(
    () =>
      currentName
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48),
    [currentName],
  );
  useEffect(() => {
    if (!server && (!currentId || currentId === "server-01" || currentId.startsWith("server-")))
      form.setValue("id", autoId.length > 1 ? autoId : "server-01", { shouldValidate: true });
  }, [autoId, currentId, form, server]);

  const editJson = (kind: "args" | "environmentReferences", raw: string) => {
    const schema = kind === "args" ? z.array(z.string().max(512)).max(64) : z.record(z.string(), z.string());
    try {
      const parsed = schema.safeParse(JSON.parse(raw));
      if (!parsed.success)
        throw new Error(kind === "args" ? "Use um array JSON de argumentos." : "Use um objeto JSON de variáveis.");
      form.setValue(kind, parsed.data as never, { shouldValidate: true, shouldDirty: true });
      form.clearErrors(kind);
    } catch (error) {
      form.setError(kind, { type: "validate", message: error instanceof Error ? error.message : "JSON inválido." });
    }
  };

  const reviewForm = form.handleSubmit((values) => {
    const currentProfiles = values.profiles ?? [];
    const defaultProfile = currentProfiles[0];
    setReview({
      ...values,
      profiles: [
        {
          id: defaultProfile?.id ?? newDefaultProfileId,
          name: defaultProfile?.name || values.name,
          executablePath: values.executablePath,
          workingDirectory: values.workingDirectory,
          ...((defaultProfile?.saveDirectory ?? values.saveDirectory)
            ? { saveDirectory: defaultProfile?.saveDirectory ?? values.saveDirectory }
            : {}),
          args: values.args,
        },
        ...currentProfiles.slice(1),
      ],
    });
  });
  const save = async () => {
    if (!review) return;
    setSaving(true);
    try {
      await api.saveServer(server?.id, review);
      onSaved();
    } catch (error) {
      form.setError("root", { message: error instanceof Error ? error.message : "Não foi possível salvar." });
      setReview(undefined);
    } finally {
      setSaving(false);
    }
  };
  const fieldError = (name: keyof FormInput) => form.formState.errors[name]?.message as string | undefined;
  const input = (name: keyof FormInput, label: string, type = "text", hint?: string) => (
    <label className="field-label">
      {label}
      <input
        type={type}
        step={type === "number" ? "1" : undefined}
        disabled={saving}
        {...form.register(
          name,
          type === "number" ? { setValueAs: (value) => (value === "" ? undefined : Number(value)) } : {},
        )}
      />
      {hint && <small>{hint}</small>}
      {fieldError(name) && <small className="field-error">{fieldError(name)}</small>}
    </label>
  );
  const sectionError = form.formState.errors.root?.message;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="form-modal" role="dialog" aria-modal="true" aria-labelledby="form-title">
        <div className="modal-head">
          <div>
            <p className="eyebrow">CONFIGURAÇÃO DO SERVIDOR</p>
            <h2 id="form-title">{server ? "Editar servidor" : "Adicionar servidor"}</h2>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Fechar">
            <X size={20} />
          </button>
        </div>
        {!review ? (
          <form onSubmit={(event) => void reviewForm(event)} className="server-form">
            <section className="form-section">
              <div className="section-title">
                <span>01</span>
                <div>
                  <h3>Identidade e inicialização</h3>
                  <p>Dados usados para identificar e iniciar esta instância.</p>
                </div>
              </div>
              <div className="form-grid">
                {input("name", "Nome do servidor")}
                {input(
                  "id",
                  "ID local",
                  "text",
                  server
                    ? "O ID é mantido para preservar o histórico."
                    : "Sugerido automaticamente; pode ser ajustado.",
                )}
                <label className="field-label">
                  Jogo
                  <input {...form.register("game")} />
                  {fieldError("game") && <small className="field-error">{fieldError("game")}</small>}
                </label>
                <label className="field-label">
                  Adaptador
                  <select
                    {...form.register("adapter", {
                      onChange: (event) =>
                        form.setValue(
                          "gameProtocol",
                          ["project-zomboid", "enshrouded"].includes(event.target.value) ? "udp" : "tcp",
                          {
                            shouldDirty: true,
                            shouldValidate: true,
                          },
                        ),
                    })}
                  >
                    <option value="generic">Genérico</option>
                    <option value="project-zomboid">Project Zomboid</option>
                    <option value="enshrouded">Enshrouded Dedicated Server</option>
                  </select>
                  {fieldError("adapter") && <small className="field-error">{fieldError("adapter")}</small>}
                </label>
                <div className="span-2">
                  {input(
                    "executablePath",
                    "Executável ou script",
                    "text",
                    "O caminho será validado no computador e dentro das pastas autorizadas.",
                  )}
                </div>
                <div className="span-2">
                  {input(
                    "workingDirectory",
                    "Diretório de trabalho",
                    "text",
                    "Por padrão, sugerimos a pasta do executável.",
                  )}
                </div>
                <div className="span-2">
                  <label className="field-label">
                    Descrição
                    <textarea rows={2} {...form.register("description")} />
                    {fieldError("description") && <small className="field-error">{fieldError("description")}</small>}
                  </label>
                </div>
              </div>
              <div className="profile-editor">
                <div className="profile-editor-head">
                  <div>
                    <h4>Mundos e saves</h4>
                    <p>
                      O launcher acima define o primeiro mundo. Informe o caminho exato do save e adicione outros mundos
                      quando necessário.
                    </p>
                  </div>
                  <Button
                    type="button"
                    onClick={() =>
                      profileFields.append({
                        id: `profile-${crypto.randomUUID()}`,
                        name: "Novo mundo",
                        executablePath: "",
                        workingDirectory: "",
                        args: [],
                      })
                    }
                  >
                    <Plus size={15} /> Adicionar mundo
                  </Button>
                </div>
                <div className="form-grid">
                  <label className="field-label">
                    Nome do primeiro mundo
                    <input {...form.register("profiles.0.name")} />
                  </label>
                  <label className="field-label">
                    Diretório exato do save
                    <input {...form.register("profiles.0.saveDirectory")} />
                    <small>Obrigatório para criar backup deste mundo.</small>
                  </label>
                </div>
                {profileFields.fields.slice(1).map((profile, offset) => {
                  const index = offset + 1;
                  return (
                    <div className="profile-editor-card" key={profile.id}>
                      <div className="profile-editor-head">
                        <strong>Mundo {index + 1}</strong>
                        <button
                          className="icon-button danger-quiet"
                          type="button"
                          aria-label={`Remover ${profile.name}`}
                          onClick={() => profileFields.remove(index)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                      <div className="form-grid">
                        <label className="field-label">
                          Nome do mundo
                          <input {...form.register(`profiles.${index}.name`)} />
                        </label>
                        <label className="field-label">
                          Arquivo de inicialização
                          <input {...form.register(`profiles.${index}.executablePath`)} />
                        </label>
                        <label className="field-label">
                          Diretório de trabalho
                          <input {...form.register(`profiles.${index}.workingDirectory`)} />
                        </label>
                        <label className="field-label">
                          Diretório exato do save
                          <input {...form.register(`profiles.${index}.saveDirectory`)} />
                          <small>Obrigatório para criar backup deste mundo.</small>
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
              {currentAdapter === "enshrouded" && (
                <div className="form-grid">
                  <label className="field-label span-2">
                    Importar enshrouded_server.json
                    <input
                      type="file"
                      accept="application/json,.json"
                      onChange={async (event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        try {
                          const imported = parseEnshroudedConfig(
                            await file.text(),
                            form.getValues("workingDirectory") || ".",
                            form.getValues("executablePath") || "enshrouded_server.exe",
                          );
                          for (const [key, value] of Object.entries(imported))
                            form.setValue(key as keyof FormInput, value as never, {
                              shouldDirty: true,
                              shouldValidate: true,
                            });
                          setImportError("");
                        } catch (error) {
                          setImportError(error instanceof Error ? error.message : "Não foi possível importar o JSON.");
                        }
                        event.target.value = "";
                      }}
                    />
                    <small>
                      Importa nome, queryPort UDP, slotCount e diretórios. Senhas de userGroups são descartadas.
                    </small>
                    {importError && <small className="field-error">{importError}</small>}
                  </label>
                  <label className="field-label">
                    Diretório de saves
                    <input {...form.register("saveDirectory")} />
                  </label>
                  <label className="field-label">
                    Diretório de logs
                    <input {...form.register("logDirectory")} />
                  </label>
                  <p className="card-hint span-2">
                    Compatível: consulta UDP Steam A2S_INFO/A2S_PLAYER e logs oficiais para disponibilidade; jogadores
                    conectados via A2S_INFO; desligamento via CTRL_BREAK_EVENT no Windows. RCON não suportado.
                    Inatividade exige consulta A2S válida.
                  </p>
                </div>
              )}
            </section>
            <section className="form-section">
              <div className="section-title">
                <span>02</span>
                <div>
                  <h3>Conexão e recursos</h3>
                  <p>Endereço e limites usados na operação local.</p>
                </div>
              </div>
              <div className="form-grid">
                {input("host", "Host local")}
                {input("publicHost", "Endereço público (opcional)")}
                {input(
                  "gamePort",
                  `Porta de conexão dos jogadores (${currentGameProtocol.toUpperCase()}) (opcional)`,
                  "number",
                )}
                <label className="field-label">
                  Protocolo de conexão do jogo
                  <select disabled={currentAdapter === "enshrouded"} {...form.register("gameProtocol")}>
                    <option value="tcp">TCP</option>
                    <option value="udp">UDP</option>
                  </select>
                  <small>
                    {currentAdapter === "enshrouded"
                      ? "Enshrouded usa UDP para conexões e Steam Server Query no queryPort importado."
                      : currentAdapter === "project-zomboid"
                        ? "Project Zomboid usa UDP por padrão; você pode alterar para TCP se sua configuração exigir."
                        : "Escolha TCP ou UDP conforme o protocolo usado para conexões dos jogadores."}
                  </small>
                </label>
                {input(
                  "monitoringPort",
                  "Porta TCP de monitoramento (opcional)",
                  "number",
                  "Verifica o serviço depois que o processo desta instância é identificado.",
                )}
                {input("maxPlayers", "Limite de jogadores", "number")}
                {input("estimatedRamMb", "RAM estimada (MB)", "number")}
                <label className="field-label checkbox-field">
                  <input type="checkbox" {...form.register("enabled")} /> Cadastro habilitado
                </label>
              </div>
            </section>
            <section className="form-section">
              <div className="section-title">
                <span>03</span>
                <div>
                  <h3>Encerramento e automação</h3>
                  <p>Ative apenas os métodos configurados pelo jogo.</p>
                </div>
              </div>
              <div className="form-grid">
                {input("shutdownInput", "Comando stdin genérico (opcional)")}
                {input("shutdownTimeoutSeconds", "Timeout de encerramento (s)", "number")}
                {input(
                  "autoShutdownAfterMinutes",
                  "Desligar sem jogadores após (min)",
                  "number",
                  "Requer RCON PZ ativo e configurado.",
                )}
                {input("shutdownWarningMinutes", "Aviso antes de desligar (min)", "number")}
                {input("startupGraceMinutes", "Carência após iniciar (min)", "number")}
                {input("startupTimeoutSeconds", "Timeout de inicialização (s)", "number")}
              </div>
            </section>
            <section className="form-section">
              <div className="section-title">
                <span>04</span>
                <div>
                  <h3>Referências locais</h3>
                  <p>Informe nomes de variáveis, nunca os valores secretos.</p>
                </div>
              </div>
              <div className="form-grid">
                {input("rconPort", "Porta administrativa RCON TCP (opcional)", "number")}
                {input("rconPasswordEnv", "Nome da variável de senha RCON")}
                <div className="span-2">
                  <label className="field-label">
                    Argumentos JSON
                    <textarea
                      rows={3}
                      spellCheck={false}
                      value={argsText}
                      onChange={(event) => {
                        setArgsText(event.target.value);
                        editJson("args", event.target.value);
                      }}
                    />
                    {fieldError("args") && <small className="field-error">{fieldError("args")}</small>}
                  </label>
                </div>
                <div className="span-2">
                  <label className="field-label">
                    Mapeamento de ambiente JSON
                    <textarea
                      rows={3}
                      spellCheck={false}
                      value={envText}
                      onChange={(event) => {
                        setEnvText(event.target.value);
                        editJson("environmentReferences", event.target.value);
                      }}
                    />
                    {fieldError("environmentReferences") && (
                      <small className="field-error">{fieldError("environmentReferences")}</small>
                    )}
                  </label>
                </div>
              </div>
            </section>
            {sectionError && <div className="inline-error">{sectionError}</div>}
            <div className="modal-actions">
              <Button type="button" onClick={onClose}>
                Cancelar
              </Button>
              <Button variant="primary" type="submit" disabled={!form.formState.isValid}>
                Revisar resumo <ChevronRight size={16} />
              </Button>
            </div>
          </form>
        ) : (
          <div className="review-pane">
            <p className="muted">
              Confira os valores antes de gravar. Nenhum processo do jogo será iniciado nesta etapa.
            </p>
            <div className="review-grid">
              {Object.entries(review).map(([key, value]) => (
                <div className="review-item" key={key}>
                  <span>{key}</span>
                  <strong>
                    {Array.isArray(value) || typeof value === "object"
                      ? JSON.stringify(value)
                      : value === undefined
                        ? "—"
                        : String(value)}
                  </strong>
                </div>
              ))}
            </div>
            {sectionError && <div className="inline-error">{sectionError}</div>}
            <div className="modal-actions">
              <Button onClick={() => setReview(undefined)}>Voltar e editar</Button>
              <Button variant="primary" disabled={saving} onClick={() => void save()}>
                <Check size={16} />
                {saving ? "Salvando…" : "Confirmar e salvar"}
              </Button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function App() {
  const [authenticated, setAuthenticated] = useState<boolean | undefined>();
  const [overview, setOverview] = useState<Overview>();
  const [settings, setSettings] = useState<{
    allowedRoots: string[];
    dataDirectory: string;
    webAddress: string;
    discord: Overview["discord"];
  }>();
  const [logs, setLogs] = useState<Awaited<ReturnType<typeof api.logs>>>();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [reminderPromptIds, setReminderPromptIds] = useState<string[]>([]);
  const [reminderServerId, setReminderServerId] = useState("");
  const [reminderProfileId, setReminderProfileId] = useState("");
  const [reminderMessage, setReminderMessage] = useState("");
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [notificationsHasMore, setNotificationsHasMore] = useState(false);
  const [backupState, setBackupState] = useState<Awaited<ReturnType<typeof api.backups>>>({
    backups: [],
    progress: [],
  });
  const [backupServerId, setBackupServerId] = useState<string>();
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupError, setBackupError] = useState<string>();
  const [page, setPage] = useState<Page>("overview");
  const [formServer, setFormServer] = useState<ServerItem | null | undefined>();
  const [toast, setToast] = useState<{ message: string; error?: boolean }>();
  const [notificationToasts, setNotificationToasts] = useState<{ id: number; title: string; message: string }[]>([]);
  const seenNotificationIds = useRef(new Set<number>());
  const [busyId, setBusyId] = useState<string>();
  const [theme, setTheme] = useState<"dark" | "light">(
    (localStorage.getItem("serverdock-theme") as "dark" | "light") ?? "dark",
  );
  const [mobileNav, setMobileNav] = useState(false);
  const [players, setPlayers] = useState<{
    name: string;
    result: { players: string[] | null; supported: boolean };
  }>();
  const [rootInput, setRootInput] = useState("");
  const [discordRegistering, setDiscordRegistering] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("serverdock-theme", theme);
  }, [theme]);

  const refresh = useCallback(async () => {
    const [nextOverview, nextSettings, nextLogs, nextBackups, nextReminders] = await Promise.all([
      api.getOverview(),
      api.getSettings(),
      api.logs(),
      api.backups(),
      api.reminders(),
    ]);
    setOverview(nextOverview);
    setSettings(nextSettings);
    setLogs(nextLogs);
    setBackupState(nextBackups);
    setReminders(nextReminders.reminders);
  }, []);

  useEffect(() => {
    void authStatus()
      .then((result) => {
        setAuthenticated(result.authenticated);
        if (result.authenticated) void refresh();
      })
      .catch(() => setAuthenticated(false));
  }, [refresh]);
  useEffect(() => {
    if (!authenticated || formServer !== undefined) return;
    const timer = window.setInterval(() => {
      void refresh().catch((error) => showToast(error, true));
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [authenticated, formServer, refresh]);
  useEffect(() => {
    if (!authenticated || formServer !== undefined) return;
    const timer = window.setInterval(() => {
      void api
        .operationProgress()
        .then(({ progress }) => {
          setBackupState((current) => ({ ...current, progress }));
        })
        .catch(() => undefined);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [authenticated, formServer]);
  useEffect(() => {
    if (!authenticated) return;
    const openedAt = Date.now();
    const pollNotifications = async (initial: boolean) => {
      const result = await api.notifications();
      const unseen = result.notifications.filter((item) => !seenNotificationIds.current.has(item.id));
      for (const item of result.notifications) seenNotificationIds.current.add(item.id);
      const arrivals = unseen.filter(
        (item) =>
          (item.source === "discord" || item.action.startsWith("Lembrete")) &&
          (!initial || Date.parse(item.createdAt) >= openedAt) &&
          (["start", "stop", "restart", "Criar backup", "Restaurar backup", "Consultar jogadores"].some((action) =>
            item.action.toLowerCase().includes(action.toLowerCase()),
          ) ||
            item.action.startsWith("Permiss\u00e3o negada")),
      );
      const reminderEvents = unseen.filter((item) => item.action.startsWith("Lembrete"));
      if (reminderEvents.length) {
        const pending = (await api.reminders()).reminders.filter((item) => !item.completedAt);
        setReminders(pending);
        setReminderPromptIds((current) => {
          const next = [...current];
          for (const event of reminderEvents) {
            for (const reminder of pending.filter((item) => item.serverId === event.serverId && (!event.profileName || item.profileName === event.profileName))) {
              if (!next.includes(reminder.id)) next.push(reminder.id);
            }
          }
          return next;
        });
      }
      if (arrivals.length) {
        setNotificationToasts((current) =>
          [
            ...current,
            ...arrivals.map((item) => ({
              id: item.id,
              title: item.action.startsWith("Permiss\u00e3o negada")
                ? "Pedido Discord recusado"
                : "Novo pedido no Discord",
              message: `${item.action === "start" ? "Iniciar servidor" : item.action === "stop" ? "Desligar servidor" : item.action === "restart" ? "Reiniciar servidor" : item.action} \u00b7 ${item.serverName}${item.profileName ? ` / ${item.profileName}` : ""} \u00b7 ${item.actor}`,
            })),
          ].slice(-4),
        );
        for (const item of arrivals) {
          window.setTimeout(
            () => setNotificationToasts((current) => current.filter((toastItem) => toastItem.id !== item.id)),
            7000,
          );
        }
      }
      setNotifications((current) => {
        const freshIds = new Set(result.notifications.map((item) => item.id));
        return [...result.notifications, ...current.filter((item) => !freshIds.has(item.id))];
      });
      setUnreadNotifications(result.unreadCount);
      setNotificationsHasMore(result.hasMore);
    };
    void pollNotifications(true).catch(() => undefined);
    const timer = window.setInterval(() => {
      void pollNotifications(false).catch(() => undefined);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [authenticated]);

  const markNotificationRead = async (id: number) => {
    const result = await api.markNotificationRead(id);
    setUnreadNotifications(result.unreadCount);
    setNotifications((current) =>
      current.map((item) => (item.id === id ? { ...item, readAt: new Date().toISOString() } : item)),
    );
  };

  const markAllNotificationsRead = async () => {
    const result = await api.markAllNotificationsRead();
    setUnreadNotifications(result.unreadCount);
    setNotifications((current) =>
      current.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() })),
    );
  };

  const loadMoreNotifications = async () => {
    const oldestId = notifications.at(-1)?.id;
    if (!oldestId) return;
    const result = await api.notifications(oldestId);
    setNotifications((current) => [...current, ...result.notifications]);
    setNotificationsHasMore(result.hasMore);
    setUnreadNotifications(result.unreadCount);
  };

  const showToast = (error: unknown, isError = false) => {
    const message = error instanceof Error ? error.message : String(error);
    setToast({ message, ...(isError ? { error: true } : {}) });
    window.setTimeout(() => setToast(undefined), 4200);
  };

  const afterLogin = async () => {
    setAuthenticated(true);
    await refresh();
  };
  const doAction = async (id: string, action: "start" | "stop" | "restart", profileId?: string) => {
    const actionName = { start: "iniciar", stop: "encerrar", restart: "reiniciar" }[action];
    if (action !== "start" && !window.confirm(`Confirmar ${actionName} o servidor ${id}?`)) return;
    setBusyId(id);
    try {
      await api.serverAction(id, action, profileId);
      await refresh();
      showToast(`Ação de ${actionName} solicitada.`);
    } catch (error) {
      if (action === "start" && error instanceof ApiError && error.operationProgress) {
        setBackupState((current) => ({
          ...current,
          progress: [...current.progress.filter((item) => item.serverId !== id), error.operationProgress!],
        }));
      }
      showToast(error, true);
    } finally {
      setBusyId(undefined);
    }
  };
  const doBackup = async (server: ServerItem, profileId: string, displayName: string | null) => {
    setBusyId(server.id);
    const poll = window.setInterval(() => {
      void api
        .serverBackups(server.id)
        .then(setBackupState)
        .catch(() => undefined);
    }, 900);
    try {
      await api.createBackup(server.id, profileId, displayName);
      setBackupState(await api.serverBackups(server.id));
      await refresh();
      showToast("Backup criado.");
    } catch (error) {
      showToast(error, true);
    } finally {
      window.clearInterval(poll);
      setBusyId(undefined);
    }
  };
  const saveBackupPolicy = async (
    server: ServerItem,
    profileId: string,
    policy: { maxBackups: number; intervalHours: number },
  ) => {
    setBusyId(server.id);
    try {
      await api.setBackupPolicy(server.id, profileId, policy);
      setBackupState(await api.serverBackups(server.id));
      showToast("Política de backup salva.");
    } catch (error) {
      showToast(error, true);
    } finally {
      setBusyId(undefined);
    }
  };
  const resetBackupCooldown = async (server: ServerItem, profileId: string) => {
    setBusyId(server.id);
    try {
      await api.resetBackupCooldown(server.id, profileId);
      setBackupState(await api.serverBackups(server.id));
      showToast("Um backup imediato foi liberado para este mundo.");
    } catch (error) {
      showToast(error, true);
    } finally {
      setBusyId(undefined);
    }
  };
  const doRestore = async (server: ServerItem, backup: BackupSummary, createSafetyBackup: boolean) => {
    setBusyId(server.id);
    const poll = window.setInterval(() => {
      void api
        .serverBackups(server.id)
        .then(setBackupState)
        .catch(() => undefined);
    }, 900);
    try {
      const result = await api.restoreBackup(server.id, backup.id, createSafetyBackup);
      setBackupState(await api.serverBackups(server.id));
      await refresh();
      showToast(
        result.warning ??
          (result.safetyBackup
            ? "Mundo restaurado; cópia de segurança criada."
            : "Mundo restaurado sem cópia de segurança."),
      );
    } catch (error) {
      showToast(error, true);
    } finally {
      window.clearInterval(poll);
      setBusyId(undefined);
    }
  };
  const doRenameBackup = async (server: ServerItem, backup: BackupSummary, displayName: string | null) => {
    try {
      await api.renameBackup(server.id, backup.id, displayName);
      setBackupState(await api.serverBackups(server.id));
      showToast(displayName ? "Backup renomeado." : "Nome personalizado removido.");
    } catch (error) {
      showToast(error, true);
    }
  };
  const doPinBackup = async (server: ServerItem, backup: BackupSummary, pinned: boolean) => {
    try {
      await api.pinBackup(server.id, backup.id, pinned);
      setBackupState(await api.serverBackups(server.id));
      showToast(pinned ? "Backup fixado fora da retenção." : "Backup liberado para retenção.");
    } catch (error) {
      showToast(error, true);
    }
  };
  const doDeleteBackup = async (server: ServerItem, backup: BackupSummary) => {
    if (!window.confirm(`Excluir o backup “${backup.displayName || backup.profileName}”?`)) return;
    try {
      await api.deleteBackup(server.id, backup.id);
      setBackupState(await api.serverBackups(server.id));
      showToast("Backup excluído.");
    } catch (error) {
      showToast(error, true);
    }
  };
  const createReminder = async () => {
    if (!reminderServerId || !reminderMessage.trim()) return;
    try {
      await api.createReminder(reminderServerId, reminderProfileId || null, reminderMessage.trim());
      setReminders((await api.reminders()).reminders);
      setReminderMessage("");
      showToast("Lembrete criado.");
    } catch (error) {
      showToast(error, true);
    }
  };
  const finishReminder = async (reminder: ReminderItem) => {
    try {
      await api.completeReminder(reminder.id);
      setReminders((current) => current.map((item) =>
        item.id === reminder.id ? { ...item, completedAt: new Date().toISOString(), completedBy: "local-web" } : item,
      ));
      setReminderPromptIds((current) => current.filter((id) => id !== reminder.id));
      showToast("Lembrete concluído.");
    } catch (error) {
      showToast(error, true);
    }
  };
  const openBackupManager = async (server: ServerItem) => {
    setBackupServerId(server.id);
    setBackupLoading(true);
    setBackupError(undefined);
    try {
      setBackupState(await api.serverBackups(server.id));
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : String(error));
    } finally {
      setBackupLoading(false);
    }
  };
  const removeServer = async (server: ServerItem) => {
    if (!window.confirm(`Remover o cadastro “${server.name}”? O processo do jogo não será encerrado.`)) return;
    try {
      await api.removeServer(server.id);
      await refresh();
      showToast("Cadastro removido.");
    } catch (error) {
      showToast(error, true);
    }
  };
  const maintenance = async (server: ServerItem) => {
    const enabled = !server.maintenance.enabled;
    const reason = enabled ? window.prompt("Motivo opcional da manutenção", server.maintenance.reason) : "";
    if (enabled && reason === null) return;
    try {
      await api.setMaintenance(server.id, enabled, reason ?? "");
      await refresh();
      showToast(enabled ? "Modo de manutenção ativado." : "Modo de manutenção encerrado.");
    } catch (error) {
      showToast(error, true);
    }
  };
  const viewPlayers = async (server: ServerItem) => {
    try {
      const result = await api.players(server.id);
      setPlayers({ name: server.name, result });
    } catch (error) {
      showToast(error, true);
    }
  };
  const saveRoot = async (action: "add" | "remove", path: string): Promise<boolean> => {
    try {
      const result = await api.root(action, path);
      setSettings((current) => (current ? { ...current, allowedRoots: result.allowedRoots } : current));
      showToast(action === "add" ? "Diretório autorizado." : "Diretório removido.");
      return true;
    } catch (error) {
      showToast(error, true);
      return false;
    }
  };

  if (authenticated === undefined)
    return (
      <div className="loading-screen">
        <div className="spinner" />
        <span>Conectando ao NexHost…</span>
      </div>
    );
  if (!authenticated) return <LoginScreen onLogin={afterLogin} />;
  const servers = overview?.servers ?? [];
  const activeReminderPrompt = reminders.find((item) => reminderPromptIds[0] === item.id);
  const online = servers.filter((server) => ["ONLINE", "RUNNING"].includes(server.state)).length;
  const discord = overview?.discord ?? { configured: false, connected: false, user: null };

  return (
    <div className="app-shell">
      {activeReminderPrompt && (
        <div className="reminder-modal-backdrop" role="presentation">
          <section className="reminder-modal" role="alertdialog" aria-modal="true" aria-labelledby="reminder-modal-title">
            <p className="eyebrow">LEMBRETE PENDENTE</p>
            <h2 id="reminder-modal-title">{activeReminderPrompt.serverName}{activeReminderPrompt.profileName ? ` · ${activeReminderPrompt.profileName}` : ""}</h2>
            <p>{activeReminderPrompt.message}</p>
            <div className="reminder-modal-actions">
              <Button onClick={() => setReminderPromptIds((current) => current.slice(1))}>Fechar</Button>
              <Button variant="primary" onClick={() => void finishReminder(activeReminderPrompt)}>Confirmar, já fiz</Button>
            </div>
          </section>
        </div>
      )}
      {mobileNav && <button className="nav-scrim" aria-label="Fechar navegação" onClick={() => setMobileNav(false)} />}
      <aside className={`sidebar ${mobileNav ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark">
            <img src="/nexhost-mark.png" alt="" aria-hidden="true" />
          </div>
          <div>
            <strong>NexHost</strong>
            <small>SERVER CONTROL</small>
          </div>
          <button className="icon-button mobile-close" onClick={() => setMobileNav(false)}>
            <X size={18} />
          </button>
        </div>
        <div className="workspace-chip">
          <span className="local-dot" /> Local host <span className="chip-address">127.0.0.1</span>
        </div>
        <p className="nav-caption">WORKSPACE</p>
        <nav>
          {nav.map((item) => (
            <button
              key={item.id}
              className={`nav-link ${page === item.id ? "nav-active" : ""}`}
              onClick={() => {
                setPage(item.id);
                setMobileNav(false);
              }}
            >
              <item.icon size={17} />
              <span>{item.label}</span>
              {item.id === "servers" && <b>{servers.length}</b>}
              {item.id === "notifications" && unreadNotifications > 0 && <b>{unreadNotifications}</b>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="connection-box">
            <span className="connection-icon">
              <ShieldCheck size={17} />
            </span>
            <div>
              <strong>Conexão privada</strong>
              <small>Este painel é local</small>
            </div>
          </div>
          <button className="nav-link" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
            <span>Tema {theme === "dark" ? "claro" : "escuro"}</span>
          </button>
          <button
            className="nav-link logout-link"
            onClick={() =>
              void logout()
                .then(() => setAuthenticated(false))
                .catch((error) => showToast(error, true))
            }
          >
            <LogOut size={17} />
            <span>Sair</span>
          </button>
        </div>
        <div className="profile-row">
          <div className="profile-avatar">SD</div>
          <div>
            <strong>Administrador local</strong>
            <small>Controle total</small>
          </div>
          <MoreHorizontal size={18} />
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-title">
            <button className="icon-button mobile-menu" onClick={() => setMobileNav(true)}>
              <Menu size={20} />
            </button>
            <div>
              <div className="breadcrumbs">
                NexHost <ChevronRight size={13} /> {nav.find((item) => item.id === page)?.label}
              </div>
              <h1>{nav.find((item) => item.id === page)?.label}</h1>
            </div>
          </div>
          <div className="topbar-actions">
            <span className="secure-pill">
              <span className="local-dot" /> Local seguro
            </span>
            <button
              className="icon-button"
              onClick={() => void refresh().catch((error) => showToast(error, true))}
              title="Atualizar dados"
            >
              <RefreshCw size={17} />
            </button>
            <div
              className={`discord-indicator ${discord.connected ? "discord-on" : ""}`}
              title={discord.connected ? `Conectado como ${discord.user}` : "Discord desconectado"}
            >
              <span /> Discord {discord.connected ? "ativo" : "offline"}
            </div>
          </div>
        </header>
        <div className="content-area">
          {page === "overview" && (
            <>
              <div className="page-intro">
                <div>
                  <p className="eyebrow">MONITORAMENTO EM TEMPO REAL</p>
                  <h2>Seus servidores, em um só lugar.</h2>
                  <p className="muted">Visão local do host e do estado das instâncias gerenciadas.</p>
                </div>
                <Button onClick={() => setFormServer(null)}>
                  <Plus size={16} /> Adicionar servidor
                </Button>
              </div>
              <div className="metric-grid">
                <MetricCard
                  label="CPU DO HOST"
                  value={`${overview?.host.cpuPercent.toFixed(0) ?? "—"}%`}
                  detail="Uso total do processador"
                  icon={Cpu}
                  progress={overview?.host.cpuPercent}
                />
                <MetricCard
                  label="MEMÓRIA RAM"
                  value={overview ? formatMb(overview.host.totalMemoryMb - overview.host.freeMemoryMb) : "—"}
                  detail={
                    overview
                      ? `${formatMb(overview.host.freeMemoryMb)} livres · ${formatMb(overview.host.reservedForStartupMb)} reservados para inicialização · mínimo livre ${formatMb(overview.host.minimumFreeMemoryMb)} · ${formatMb(overview.host.availableForNewStartMb)} disponíveis para novas inicializações`
                      : "Aguardando dados"
                  }
                  icon={Activity}
                  progress={overview ? (1 - overview.host.freeMemoryMb / overview.host.totalMemoryMb) * 100 : 0}
                  tone="violet"
                />
                <MetricCard
                  label="ARMAZENAMENTO LIVRE"
                  value={overview ? formatMb(overview.host.freeDiskMb) : "—"}
                  detail="Volume de dados do NexHost"
                  icon={HardDrive}
                  tone="amber"
                />
                <MetricCard
                  label="INSTÂNCIAS ATIVAS"
                  value={`${online} / ${servers.length}`}
                  detail={`${overview?.managedCount ?? 0} processos sob gerenciamento`}
                  icon={Gauge}
                  tone="green"
                />
              </div>
              <section className="section-block">
                <div className="section-head">
                  <div>
                    <h2>Servidores cadastrados</h2>
                    <p>Estado e controles disponíveis para cada instância.</p>
                  </div>
                  <button className="text-link" onClick={() => setPage("servers")}>
                    Ver todos <ArrowUpRight size={14} />
                  </button>
                </div>
                {servers.length ? (
                  <div className="server-grid">
                    {servers.slice(0, 6).map((server) => (
                      <ServerCard
                        key={server.id}
                        server={server}
                        busy={busyId === server.id}
                        onAction={(id, action, profileId) => void doAction(id, action, profileId)}
                        onEdit={(value) => setFormServer(value)}
                        onRemove={(value) => void removeServer(value)}
                        onPlayers={(value) => void viewPlayers(value)}
                        onMaintenance={(value) => void maintenance(value)}
                        progress={backupState.progress.find((item) => item.serverId === server.id)}
                        onManageBackups={(value) => void openBackupManager(value)}
                      />
                    ))}
                  </div>
                ) : (
                  <EmptyState onAdd={() => setFormServer(null)} />
                )}
              </section>
              <div className="lower-grid">
                <section className="surface-card">
                  <div className="section-head compact">
                    <div>
                      <h2>Atividade recente</h2>
                      <p>Últimas operações administrativas.</p>
                    </div>
                    <FileClock size={17} className="muted-icon" />
                  </div>
                  <div className="activity-list">
                    {(logs?.audit ?? []).slice(0, 5).map((entry) => (
                      <div className="activity-row" key={entry.id}>
                        <span className="activity-dot" />
                        <div>
                          <strong>{entry.action}</strong>
                          <small>
                            {entry.serverId ?? "NexHost"} · {new Date(entry.occurredAt).toLocaleString("pt-BR")}
                          </small>
                        </div>
                      </div>
                    ))}
                    {!logs?.audit.length && <p className="muted">Nenhuma operação registrada ainda.</p>}
                  </div>
                </section>
                <section className="surface-card">
                  <div className="section-head compact">
                    <div>
                      <h2>Integrações</h2>
                      <p>Serviços conectados a esta instância.</p>
                    </div>
                    <Command size={17} className="muted-icon" />
                  </div>
                  <div className="integration-row">
                    <div className="integration-mark discord-mark">D</div>
                    <div>
                      <strong>Discord Gateway</strong>
                      <small>
                        {discord.configured ? (discord.user ?? "Credenciais configuradas") : "Ainda não configurado"}
                      </small>
                    </div>
                    <span className={`mini-status ${discord.connected ? "mini-on" : ""}`}>
                      <i />
                      {discord.connected ? "Conectado" : "Offline"}
                    </span>
                  </div>
                  <div className="integration-row">
                    <div className="integration-mark db-mark">
                      <Database size={16} />
                    </div>
                    <div>
                      <strong>SQLite local</strong>
                      <small>Banco compartilhado pelo NexHost</small>
                    </div>
                    <span className="mini-status mini-on">
                      <i />
                      Pronto
                    </span>
                  </div>
                </section>
              </div>
            </>
          )}

          {page === "servers" && (
            <>
              <div className="page-intro">
                <div>
                  <p className="eyebrow">INSTÂNCIAS</p>
                  <h2>Servidores dedicados</h2>
                  <p className="muted">Cadastre, edite e acompanhe as instâncias locais.</p>
                </div>
                <Button variant="primary" onClick={() => setFormServer(null)}>
                  <Plus size={16} /> Novo servidor
                </Button>
              </div>
              {servers.length ? (
                <div className="server-grid">
                  {servers.map((server) => (
                    <ServerCard
                      key={server.id}
                      server={server}
                      busy={busyId === server.id}
                      onAction={(id, action, profileId) => void doAction(id, action, profileId)}
                      onEdit={(value) => setFormServer(value)}
                      onRemove={(value) => void removeServer(value)}
                      onPlayers={(value) => void viewPlayers(value)}
                      onMaintenance={(value) => void maintenance(value)}
                      progress={backupState.progress.find((item) => item.serverId === server.id)}
                      onManageBackups={(value) => void openBackupManager(value)}
                    />
                  ))}
                </div>
              ) : (
                <EmptyState onAdd={() => setFormServer(null)} />
              )}
            </>
          )}

          {page === "settings" && (
            <>
              <div className="page-intro">
                <div>
                  <p className="eyebrow">SEGURANÇA E AMBIENTE</p>
                  <h2>Configurações locais</h2>
                  <p className="muted">Controle onde o NexHost pode executar arquivos cadastrados.</p>
                </div>
              </div>
              <div className="settings-layout">
                <section className="surface-card settings-card">
                  <div className="section-head compact">
                    <div>
                      <h2>Pastas autorizadas</h2>
                      <p>Executáveis e diretórios de trabalho precisam estar dentro destas pastas.</p>
                    </div>
                    <ShieldCheck size={19} className="muted-icon" />
                  </div>
                  <div className="root-list">
                    {(settings?.allowedRoots ?? []).map((root) => (
                      <div className="root-row" key={root}>
                        <div className="root-icon">
                          <HardDrive size={16} />
                        </div>
                        <code>{root}</code>
                        <button
                          className="icon-button danger-quiet"
                          title="Revogar acesso"
                          onClick={() => void saveRoot("remove", root)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    ))}
                    {!settings?.allowedRoots.length && (
                      <div className="empty-inline">
                        Nenhum diretório autorizado. Adicione uma pasta dedicada antes de cadastrar servidores.
                      </div>
                    )}
                  </div>
                  <form
                    className="root-add"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (rootInput.trim()) void saveRoot("add", rootInput).then((saved) => saved && setRootInput(""));
                    }}
                  >
                    <input
                      value={rootInput}
                      onChange={(event) => setRootInput(event.target.value)}
                      placeholder={"C:\\Games\\DedicatedServers"}
                      aria-label="Caminho da pasta para autorizar"
                    />
                    <Button type="submit" disabled={!rootInput.trim()}>
                      <FolderPlus size={16} /> Autorizar pasta
                    </Button>
                  </form>
                  <div className="security-callout">
                    <ShieldCheck size={17} />
                    <span>
                      O caminho é resolvido pelo sistema de arquivos antes de ser salvo. Pastas usadas por servidores
                      não podem ser removidas.
                    </span>
                  </div>
                </section>
                <section className="surface-card settings-card">
                  <div className="section-head compact">
                    <div>
                      <h2>Instância</h2>
                      <p>Valores ativos do painel local.</p>
                    </div>
                    <Settings2 size={18} className="muted-icon" />
                  </div>
                  <div className="setting-info">
                    <span>Endereço</span>
                    <strong>{settings?.webAddress ?? "http://127.0.0.1:3210"}</strong>
                  </div>
                  <div className="setting-info">
                    <span>Diretório de dados</span>
                    <strong className="wrap-code">{settings?.dataDirectory ?? "—"}</strong>
                  </div>
                  <div className="setting-info">
                    <span>Host permitido</span>
                    <strong>127.0.0.1 somente</strong>
                  </div>
                  <div className="setting-info">
                    <span>Token e sessão</span>
                    <strong>Armazenados localmente fora do Git</strong>
                  </div>
                </section>
              </div>
            </>
          )}

          {page === "discord" && (
            <>
              <div className="page-intro">
                <div>
                  <p className="eyebrow">INTEGRAÇÃO</p>
                  <h2>Discord Gateway</h2>
                  <p className="muted">Estado da conexão e do painel persistente.</p>
                </div>
              </div>
              <section className="surface-card discord-card">
                <div className="discord-hero">
                  <div className="discord-big">D</div>
                  <div>
                    <p className="eyebrow">BOT NEXHOST</p>
                    <h2>
                      {discord.connected
                        ? "Conectado"
                        : discord.configured
                          ? "Credenciais configuradas"
                          : "Não configurado"}
                    </h2>
                    <p className="muted">
                      {discord.connected
                        ? `Sessão ativa como ${discord.user}.`
                        : "Configure o bot no arquivo local .env e reinicie o NexHost para conectar."}
                    </p>
                  </div>
                  <span className={`status ${discord.connected ? "status-good" : "status-idle"}`}>
                    <i />
                    {discord.connected ? "ONLINE" : "OFFLINE"}
                  </span>
                </div>
                <div className="discord-facts">
                  <div>
                    <span>Gateway</span>
                    <strong>{discord.connected ? "Sessão ativa" : "Aguardando credenciais"}</strong>
                  </div>
                  <div>
                    <span>Token</span>
                    <strong>Nunca exibido neste painel</strong>
                  </div>
                  <div>
                    <span>Operação</span>
                    <strong>Mesmo núcleo de processos local</strong>
                  </div>
                </div>
                <div className="security-callout">
                  <ShieldCheck size={17} />
                  <span>O conteúdo do .env e o token do bot não são enviados ao navegador.</span>
                </div>
                <div className="row-actions">
                  <Button
                    variant="primary"
                    disabled={!discord.configured || discordRegistering}
                    onClick={() => {
                      setDiscordRegistering(true);
                      void api
                        .registerDiscordCommands()
                        .then(async () => {
                          await refresh();
                          showToast("Comandos do Discord registrados.");
                        })
                        .catch(async (error: unknown) => {
                          await refresh().catch(() => undefined);
                          showToast(error, true);
                        })
                        .finally(() => setDiscordRegistering(false));
                    }}
                  >
                    <RefreshCw size={15} className={discordRegistering ? "spin" : ""} />
                    {discordRegistering ? "Registrando comandos…" : "Atualizar comandos do Discord"}
                  </Button>
                  <span className="muted">
                    Registro automático ao iniciar · estado: {discord.commandRegistration?.state ?? "desconhecido"}
                  </span>
                </div>
                {discord.commandRegistration?.error && (
                  <div className="inline-error" role="status">
                    O NexHost continua funcionando. Falha no registro: {discord.commandRegistration.error}
                  </div>
                )}
              </section>
            </>
          )}

          {page === "notifications" && (
            <>
              <div className="page-intro">
                <div>
                  <p className="eyebrow">ATIVIDADE RECENTE</p>
                  <h2>Notificações</h2>
                  <p className="muted">Pedidos, resultados e alertas operacionais dos últimos 90 dias.</p>
                </div>
                <div className="row-actions">
                  <Button
                    onClick={() =>
                      void api
                        .notifications()
                        .then((result) => {
                          setNotifications(result.notifications);
                          setUnreadNotifications(result.unreadCount);
                          setNotificationsHasMore(result.hasMore);
                        })
                        .catch((error) => showToast(error, true))
                    }
                  >
                    <RefreshCw size={15} /> Atualizar
                  </Button>
                  <Button
                    disabled={unreadNotifications === 0}
                    onClick={() => void markAllNotificationsRead().catch((error) => showToast(error, true))}
                  >
                    <Check size={15} /> Marcar todas como lidas
                  </Button>
                </div>
              </div>
              <section className="surface-card table-card">
                <section className="reminder-manager">
                  <div className="section-head compact">
                    <div>
                      <h2>Lembretes de configuração</h2>
                      <p>Mostrados depois do desligamento e antes da próxima inicialização.</p>
                    </div>
                    <Bell size={18} className="muted-icon" />
                  </div>
                  <form className="reminder-form" onSubmit={(event) => { event.preventDefault(); void createReminder(); }}>
                    <label className="field-label">
                      Servidor
                      <select value={reminderServerId} onChange={(event) => { setReminderServerId(event.currentTarget.value); setReminderProfileId(""); }} required>
                        <option value="">Selecione um servidor</option>
                        {(overview?.servers ?? []).map((server) => <option key={server.id} value={server.id}>{server.name}</option>)}
                      </select>
                    </label>
                    <label className="field-label">
                      Mundo/save
                      <select value={reminderProfileId} onChange={(event) => setReminderProfileId(event.currentTarget.value)} disabled={!reminderServerId}>
                        <option value="">Todos os mundos</option>
                        {(overview?.servers.find((server) => server.id === reminderServerId)?.profiles ?? []).map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
                      </select>
                    </label>
                    <label className="field-label reminder-message-field">
                      O que lembrar?
                      <textarea maxLength={500} rows={2} value={reminderMessage} onChange={(event) => setReminderMessage(event.currentTarget.value)} placeholder="Ex.: ajustar a configuração de sangue antes da próxima sessão" required />
                    </label>
                    <Button variant="primary" disabled={!reminderServerId || !reminderMessage.trim()}><Plus size={15} /> Criar lembrete</Button>
                  </form>
                  <div className="reminder-list">
                    {reminders.filter((item) => !item.completedAt).map((item) => (
                      <article className="reminder-item" key={item.id}>
                        <div><strong>{item.serverName}{item.profileName ? ` · ${item.profileName}` : " · todos os mundos"}</strong><p>{item.message}</p><small>Criado em {new Date(item.createdAt).toLocaleString("pt-BR")}</small></div>
                        <Button onClick={() => void finishReminder(item)}><Check size={14} /> Concluído</Button>
                      </article>
                    ))}
                    {!reminders.some((item) => !item.completedAt) && <p className="empty-inline">Nenhum lembrete pendente.</p>}
                  </div>
                </section>
              </section>
              <section className="surface-card table-card">
                <div className="section-head compact">
                  <div>
                    <h2>{unreadNotifications} não lidas</h2>
                    <p>Atualização automática a cada 5 segundos · retenção de 90 dias</p>
                  </div>
                  <Bell size={18} className="muted-icon" />
                </div>
                <div className="notification-list">
                  {notifications.map((item) => (
                    <article
                      className={`notification-item ${item.readAt ? "notification-read" : "notification-unread"}`}
                      key={item.id}
                    >
                      <div className="notification-heading">
                        <span className={`notification-status notification-${item.status}`}>
                          {item.status === "pending"
                            ? "Em andamento"
                            : item.status === "success"
                              ? "Concluída"
                              : item.status === "failed"
                                ? "Falhou"
                                : item.status === "unconfirmed"
                                  ? "Não confirmada"
                                  : item.status === "warning"
                                    ? "Atenção"
                                    : "Informação"}
                        </span>
                        <strong>{item.action}</strong>
                        <time>{new Date(item.createdAt).toLocaleString("pt-BR")}</time>
                      </div>
                      <p>{item.message}</p>
                      <div className="notification-meta">
                        <span>
                          {item.serverName}
                          {item.profileName ? ` · ${item.profileName}` : ""}
                        </span>
                        <span>
                          {item.source === "web" ? "Web" : item.source === "discord" ? "Discord" : "Sistema"} ·{" "}
                          {item.actor}
                        </span>
                        {item.updatedAt !== item.createdAt && (
                          <span>Atualizada {new Date(item.updatedAt).toLocaleTimeString("pt-BR")}</span>
                        )}
                      </div>
                      {!item.readAt && (
                        <Button
                          onClick={() => void markNotificationRead(item.id).catch((error) => showToast(error, true))}
                        >
                          Marcar como lida
                        </Button>
                      )}
                    </article>
                  ))}
                  {notifications.length === 0 && <p className="empty-inline">Nenhuma notificação registrada.</p>}
                </div>
                {notificationsHasMore && (
                  <div className="modal-actions">
                    <Button onClick={() => void loadMoreNotifications().catch((error) => showToast(error, true))}>
                      Carregar notifica??es anteriores
                    </Button>
                  </div>
                )}
              </section>
            </>
          )}

          {page === "logs" && (
            <>
              <div className="page-intro">
                <div>
                  <p className="eyebrow">TRILHA DE OPERAÇÕES</p>
                  <h2>Logs e auditoria</h2>
                  <p className="muted">Eventos administrativos e sessões de processo registrados no SQLite.</p>
                </div>
                <Button onClick={() => void refresh().catch((error) => showToast(error, true))}>
                  <RefreshCw size={15} /> Atualizar
                </Button>
              </div>
              <section className="surface-card table-card">
                <div className="section-head compact">
                  <div>
                    <h2>Auditoria</h2>
                    <p>Eventos mais recentes</p>
                  </div>
                  <ListChecks size={18} className="muted-icon" />
                </div>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Horário</th>
                        <th>Ação</th>
                        <th>Servidor</th>
                        <th>Ator</th>
                        <th>Detalhes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(logs?.audit ?? []).map((entry) => (
                        <tr key={entry.id}>
                          <td>{new Date(entry.occurredAt).toLocaleString("pt-BR")}</td>
                          <td>
                            <span className="event-tag">{entry.action}</span>
                          </td>
                          <td>{entry.serverId ?? "—"}</td>
                          <td>{entry.actorId ?? "local"}</td>
                          <td>{Object.keys(entry.details).length ? JSON.stringify(entry.details) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!logs?.audit.length && <p className="empty-inline">Nenhum evento registrado.</p>}
                </div>
              </section>
              <section className="surface-card table-card">
                <div className="section-head compact">
                  <div>
                    <h2>Sessões de processo</h2>
                    <p>Inícios e encerramentos do ciclo de vida</p>
                  </div>
                  <Clock3 size={18} className="muted-icon" />
                </div>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Início</th>
                        <th>Servidor</th>
                        <th>Motivo</th>
                        <th>Encerrado</th>
                        <th>Exit code</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(logs?.sessions ?? []).map((session) => (
                        <tr key={session.id}>
                          <td>{new Date(session.startedAt).toLocaleString("pt-BR")}</td>
                          <td>{session.serverId}</td>
                          <td>{session.startReason}</td>
                          <td>
                            {session.stoppedAt ? new Date(session.stoppedAt).toLocaleString("pt-BR") : "Em andamento"}
                          </td>
                          <td>{session.exitCode ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!logs?.sessions.length && <p className="empty-inline">Nenhuma sessão registrada.</p>}
                </div>
              </section>
            </>
          )}
        </div>
        <footer className="app-footer">
          <span>
            NexHost <b>·</b> Local-first server control
          </span>
          <span>
            <span className="local-dot" /> Protegido em loopback <b>·</b>{" "}
            {overview ? formatUptime(overview.host.uptimeSeconds) : ""} uptime do host
          </span>
        </footer>
      </main>
      {formServer !== undefined && (
        <ServerForm
          server={formServer ?? undefined}
          onClose={() => setFormServer(undefined)}
          onSaved={() => {
            setFormServer(undefined);
            void refresh().then(() => showToast("Configuração salva."));
          }}
        />
      )}
      {players && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPlayers(undefined);
          }}
        >
          <section className="players-modal" role="dialog" aria-modal="true">
            <div className="modal-head">
              <div>
                <p className="eyebrow">JOGADORES ONLINE</p>
                <h2>{players.name}</h2>
              </div>
              <button className="icon-button" onClick={() => setPlayers(undefined)}>
                <X size={19} />
              </button>
            </div>
            {!players.result.supported ? (
              <p className="players-message">Este adaptador não oferece consulta de nomes de jogadores.</p>
            ) : players.result.players === null ? (
              <p className="players-message">
                Não foi possível consultar os jogadores agora. Isso não significa que o servidor esteja vazio.
              </p>
            ) : (
              <>
                <p className="players-count">
                  {players.result.players.length} jogador{players.result.players.length === 1 ? "" : "es"} conectado
                  {players.result.players.length === 1 ? "" : "s"}
                </p>
                {players.result.players.length > 0 ? (
                  <ol className="players-list">
                    {players.result.players.map((name, index) => (
                      <li key={`${index}-${name}`}>{name}</li>
                    ))}
                  </ol>
                ) : (
                  <p className="players-message">Nenhum jogador conectado.</p>
                )}
              </>
            )}
            <Button onClick={() => setPlayers(undefined)}>Fechar</Button>
          </section>
        </div>
      )}
      {backupServerId &&
        (() => {
          const server = servers.find((item) => item.id === backupServerId);
          return server ? (
            <BackupManagerModal
              server={server}
              backups={backupState.backups.filter((backup) => backup.serverId === server.id)}
              progress={backupState.progress.find((item) => item.serverId === server.id)}
              policies={
                backupState.policies?.filter((policy) =>
                  server.profiles.some((profile) => profile.id === policy.profileId),
                ) ?? []
              }
              busy={busyId === server.id}
              loading={backupLoading}
              error={backupError}
              onClose={() => setBackupServerId(undefined)}
              onCreate={(profileId, displayName) => void doBackup(server, profileId, displayName)}
              onRestore={(backup, createSafetyBackup) => void doRestore(server, backup, createSafetyBackup)}
              onRename={(backup, displayName) => void doRenameBackup(server, backup, displayName)}
              onPin={(backup, pinned) => void doPinBackup(server, backup, pinned)}
              onDelete={(backup) => void doDeleteBackup(server, backup)}
              onSavePolicy={(profileId, policy) => void saveBackupPolicy(server, profileId, policy)}
              onResetCooldown={(profileId) => void resetBackupCooldown(server, profileId)}
            />
          ) : null;
        })()}
      {toast && (
        <div className={`toast ${toast.error ? "toast-error" : ""}`}>
          <span>{toast.error ? <X size={16} /> : <Check size={16} />}</span>
          {toast.message}
        </div>
      )}
      {notificationToasts.length > 0 && (
        <div className="notification-toast-stack" aria-live="polite" aria-relevant="additions">
          {notificationToasts.map((item) => (
            <div className="notification-toast" key={item.id}>
              <Bell size={18} />
              <div>
                <strong>{item.title}</strong>
                <span>{item.message}</span>
              </div>
              <button
                className="icon-button"
                aria-label="Fechar notificação"
                onClick={() =>
                  setNotificationToasts((current) => current.filter((toastItem) => toastItem.id !== item.id))
                }
              >
                <X size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function EmptyState({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="empty-state">
      <div className="empty-illustration">
        <Server size={26} />
        <span />
        <span />
      </div>
      <h3>Nenhuma instância cadastrada</h3>
      <p>Adicione um servidor dedicado para acompanhar seu estado e usar os controles locais.</p>
      <Button variant="primary" onClick={onAdd}>
        <Plus size={16} /> Cadastrar servidor
      </Button>
    </div>
  );
}

export default App;
