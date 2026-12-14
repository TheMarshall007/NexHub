export interface BackupProfileGroup<TProfile, TBackup> {
  profile: TProfile;
  backups: TBackup[];
}

export function groupBackupsByProfile<TProfile extends { id: string }, TBackup extends { profileId: string }>(
  profiles: readonly TProfile[],
  backups: readonly TBackup[],
): BackupProfileGroup<TProfile, TBackup>[] {
  return profiles.map((profile) => ({
    profile,
    backups: backups.filter((backup) => backup.profileId === profile.id),
  }));
}
