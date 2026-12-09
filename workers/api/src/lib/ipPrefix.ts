// Coarse client network prefix for rate-limit keys (REL-102 #42): the /24
// of an IPv4 address or the /48 of an IPv6 address. The full address never
// goes into a key or a log line.
export function ipPrefix(ip: string | null | undefined): string {
  if (!ip) return "unknown";
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (ip.includes(":")) {
    const [head] = ip.trim().toLowerCase().split("::");
    const groups = head.split(":").filter((g) => g.length > 0);
    // Pad to three groups when "::" falls inside the first 48 bits.
    while (groups.length < 3) groups.push("0");
    return `${groups.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/48`;
  }
  return "unknown";
}
