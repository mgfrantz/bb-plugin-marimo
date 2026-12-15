export interface TunnelIdentityLike {
  readonly label: string;
  readonly baseDomain: string;
}

export function tunnelHostname(
  identity: TunnelIdentityLike,
  port: number,
): string {
  return `${identity.label}--${port}.${identity.baseDomain}`;
}

export function tunnelOrigin(
  identity: TunnelIdentityLike,
  port: number,
): string {
  return `https://${tunnelHostname(identity, port)}`;
}

export function tunnelUrl(
  identity: TunnelIdentityLike,
  port: number,
  token: string,
): string {
  return `${tunnelOrigin(identity, port)}/?access_token=${encodeURIComponent(token)}`;
}

export function loopbackOrigin(port: number): string {
  return `http://127.0.0.1:${port}`;
}

export function loopbackUrl(port: number, token: string): string {
  return `${loopbackOrigin(port)}/?access_token=${encodeURIComponent(token)}`;
}
