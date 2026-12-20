type ProxyResolver = (url: string) => Promise<string>;
let resolver: ProxyResolver | undefined;

export function setRuntimeProxyResolver(value?: ProxyResolver) {
  resolver = value;
}

// Native CLIs do not read Chromium's Windows/PAC proxy configuration.
// Bridge it into each child environment without changing system settings.
export async function runtimeNetworkEnvironment(env: NodeJS.ProcessEnv, url: string) {
  const next = { ...env };
  if (!resolver || Object.entries(env).some(([key, value]) => value && /^(https?_proxy|all_proxy)$/i.test(key))) return next;
  const route = (await resolver(url)).split(";")[0].trim();
  if (!route || route === "DIRECT") return next;
  const match = /^(PROXY|HTTPS|SOCKS5?|SOCKS)\s+([^\s]+)$/i.exec(route);
  if (!match) throw Error("无法将系统代理配置传给 CLI");
  const scheme = match[1].toUpperCase() === "HTTPS" ? "https" : /^SOCKS/i.test(match[1]) ? "socks5h" : "http";
  const proxy = new URL(`${scheme}://${match[2]}`).toString();
  next.HTTPS_PROXY = proxy;
  next.HTTP_PROXY = proxy;
  next.NO_PROXY = env.NO_PROXY || env.no_proxy || "localhost,127.0.0.1,::1";
  return next;
}
