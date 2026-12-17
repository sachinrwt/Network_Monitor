export interface ValidationFieldError {
  field: string;
  code: string;
  message: string;
}

export type ValidationResult<T = string> =
  | { ok: true; value: T; warnings?: string[] }
  | { ok: false; error: ValidationFieldError };

export function ipv4ToInt(ip: string): number | null;
export function ipInCidrV4(ip: string, cidr: string): boolean;
export function isPrivateIpv4(ip: string): boolean;
export function validateIpv4(raw: unknown, opts?: { field?: string; hostOnly?: boolean; allowLinkLocal?: boolean }): ValidationResult<string>;
export function validateCidr(raw: unknown, opts?: { field?: string }): ValidationResult<string>;
export function validateIpv6(raw: unknown, opts?: { field?: string; allowZoneId?: boolean }): ValidationResult<string>;
export function validateHostname(raw: unknown, opts?: { field?: string }): ValidationResult<string>;
export function validateMac(raw: unknown, opts?: { field?: string; deviceOnly?: boolean }): ValidationResult<string>;
export function validateVlanId(raw: unknown, opts?: { field?: string }): ValidationResult<number>;
export function validatePort(raw: unknown, opts?: { field?: string }): ValidationResult<number>;
export function validateSwitchPort(raw: unknown, validPorts?: number[], opts?: { field?: string }): ValidationResult<number>;
export function validateControllerUrl(raw: unknown, opts?: { field?: string; allowPublic?: boolean }): ValidationResult<string>;
export function validateLabel(raw: unknown, opts?: { field?: string; maxLen?: number }): ValidationResult<string>;
export function validateUsername(raw: unknown, opts?: { field?: string }): ValidationResult<string>;
export function validateSubnetMembership(ipRaw: unknown, cidrRaw: unknown, opts?: { field?: string }): ValidationResult<string>;
