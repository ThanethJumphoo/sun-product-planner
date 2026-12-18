export function getJwtAccessSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret === 'super-secret') {
    if (process.env.NODE_ENV === 'test') {
      return 'test-only-access-secret-do-not-use-in-prod';
    }
    throw new Error(
      'JWT_SECRET environment variable must be set to a strong secret.',
    );
  }
  return secret;
}

export function getJwtRefreshSecret(): string {
  const refreshSecret = process.env.JWT_REFRESH_SECRET;
  if (refreshSecret) {
    return refreshSecret;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'JWT_REFRESH_SECRET environment variable must be set in production.',
    );
  }
  return `${getJwtAccessSecret()}:refresh`;
}
