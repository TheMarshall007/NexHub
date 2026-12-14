import type { ServerLaunchProfile, ServerRecord } from "../domain/server.js";

export function profileForServer(server: ServerRecord, profileId?: string): ServerLaunchProfile {
  const profiles = server.profiles;
  if (!profiles.length) throw new Error("Este servidor não possui um perfil de inicialização configurado.");
  if (profileId === undefined && profiles.length > 1) {
    throw new Error("Selecione o mundo que deseja iniciar.");
  }
  const profile = profileId === undefined ? profiles[0] : profiles.find((item) => item.id === profileId);
  if (!profile) throw new Error("O perfil selecionado não pertence a este servidor.");
  return profile;
}

export function serverForProfile(server: ServerRecord, profile: ServerLaunchProfile): ServerRecord {
  return {
    ...server,
    executablePath: profile.executablePath,
    workingDirectory: profile.workingDirectory,
    ...(profile.saveDirectory === undefined ? { saveDirectory: undefined } : { saveDirectory: profile.saveDirectory }),
    args: profile.args,
  };
}
