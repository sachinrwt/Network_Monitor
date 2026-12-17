# Shared Input Validation Rules

Validation is implemented in a single pure, dependency-free module (`shared/validation.mjs`) imported by both the backend and frontend, verified against `shared/validation_vectors.json`. The backend always re-validates authoritatively.

## Rules Summary

- **IPv4 (`validateIpv4`):** Four decimal octets `0..255`, no leading zeros; `hostOnly: true` rejects `0.0.0.0`, `255.255.255.255`, loopback (`127.0.0.0/8`), multicast (`224.0.0.0/4`), and link-local (`169.254.0.0/16`).
- **CIDR (`validateCidr`):** Valid IPv4 plus `/0..32`.
- **Hostname (`validateHostname`):** RFC 1123 labels (`1..63` chars, alphanumeric + interior hyphens), total length `<= 253`.
- **MAC (`validateMac`):** Accepts colon, dash, Cisco dot, or bare hex; normalizes to lowercase colon format (`aa:bb:cc:dd:ee:ff`); `deviceOnly: true` rejects all-zeros, broadcast, and multicast MACs.
- **VLAN ID (`validateVlanId`):** Integer `1..4094`.
- **TCP/UDP Port (`validatePort`):** Integer `1..65535`.
- **Switch Port (`validateSwitchPort`):** Must exist in the target switch's inventory.
- **Controller URL (`validateControllerUrl`):** `https://` only, no embedded credentials, no path, optional port `1..65535`, private RFC 1918 addresses only unless `ALLOW_PUBLIC_CONTROLLER_HOSTS=true`.
- **Labels (`validateLabel`):** `1..64` printable characters, no control characters or leading/trailing spaces.
- **Usernames (`validateUsername`):** `3..64` characters `[a-zA-Z0-9._-]`.
- **Subnet Membership (`validateSubnetMembership`):** IPv4 must lie inside the target VLAN CIDR and must not be the network or broadcast address.
