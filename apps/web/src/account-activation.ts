export interface ActivationProfile {
  avatar: string | null;
  bio: string;
  displayName: string;
  firstName: string;
  lastName: string;
}

export async function loadActivationProfile(token: string): Promise<{
  profile: ActivationProfile;
  recovered: boolean;
  freeRegistration: boolean;
}> {
  const response = await fetch('/api/account/activation/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify({ token }),
  });
  const payload = (await response.json().catch(() => null)) as {
    profile?: ActivationProfile;
    recovered?: boolean;
    freeRegistration?: boolean;
  } | null;
  if (!response.ok || !payload?.profile || typeof payload.recovered !== 'boolean')
    throw new Error('ACTIVATION_PROFILE_UNAVAILABLE');
  return {
    profile: payload.profile,
    recovered: payload.recovered,
    freeRegistration: payload.freeRegistration === true,
  };
}
