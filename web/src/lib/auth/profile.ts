export type CognitoUserProfile = {
  email?: unknown;
  name?: unknown;
  preferred_username?: unknown;
  sub?: unknown;
};

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim();
  return normalized || undefined;
}

export function normalizeDisplayName(value: unknown): string | undefined {
  return trimmedString(value);
}

export function displayNameFromProfile(
  profile: CognitoUserProfile,
  expectedSubject: string,
): string | undefined {
  if (trimmedString(profile.sub) !== expectedSubject) {
    return undefined;
  }
  return (
    trimmedString(profile.email) ??
    trimmedString(profile.preferred_username) ??
    trimmedString(profile.name)
  );
}

