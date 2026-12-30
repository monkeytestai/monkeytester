/**
 * Registrable-domain helper for auth origin scope.
 * Multi-tenant hosts and multi-part public suffixes stay isolated:
 * `evil.vercel.app` is never the same site as `victim.vercel.app`,
 * and `evil.co.uk` is never the same site as `victim.co.uk`.
 */

const PUBLIC_SUFFIXES = new Set([
  // Multi-tenant hosting named by the auth origin policy.
  'vercel.app',
  'pages.dev',
  'netlify.app',
  'herokuapp.com',
  'appspot.com',
  'web.app',
  'firebaseapp.com',
  'github.io',
  'lovable.app',
  'hostingersite.com',
  'onrender.com',
  'fly.dev',
  'railway.app',
  'workers.dev',
  'supabase.co',
  'supabase.in',
  'amazonaws.com',
  'azurewebsites.net',
  'cloudfront.net',
  'azurestaticapps.net',
  'cloudfunctions.net',
  'heroku.com',
  'ngrok.io',
  'ngrok.app',
  'loca.lt',
  'repl.co',
  'replit.dev',
  'glitch.me',
  'surge.sh',
  'now.sh',
  'vercel.dev',
  'netlify.com',
  'render.com',
  'fly.io',
  'railway.com',
  'up.railway.app',
  'cyclic.app',
  'cyclic.cloud',
  'deno.dev',
  'pages.gay',
  'gitlab.io',
  'bitbucket.io',
  'wordpress.com',
  'blogspot.com',
  'appspot.com',
  'googleusercontent.com',
  'azureedge.net',
  'trafficmanager.net',
  'elasticbeanstalk.com',
  's3.amazonaws.com',
  // Common multi-part public suffixes.
  'co.uk', 'org.uk', 'me.uk', 'ac.uk', 'gov.uk', 'net.uk', 'ltd.uk', 'plc.uk', 'sch.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'asn.au', 'id.au',
  'co.in', 'net.in', 'org.in', 'firm.in', 'gen.in', 'ind.in', 'ac.in', 'edu.in', 'gov.in', 'res.in',
  'co.nz', 'net.nz', 'org.nz', 'govt.nz', 'ac.nz', 'geek.nz',
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'ad.jp', 'ed.jp', 'go.jp', 'gr.jp', 'lg.jp',
  'com.br', 'net.br', 'org.br', 'gov.br', 'edu.br',
  'com.mx', 'org.mx', 'gob.mx', 'edu.mx',
  'co.za', 'org.za', 'web.za', 'gov.za',
  'com.sg', 'edu.sg', 'gov.sg', 'org.sg', 'net.sg',
  'com.hk', 'edu.hk', 'gov.hk', 'org.hk', 'net.hk',
  'com.tw', 'org.tw', 'edu.tw', 'gov.tw', 'idv.tw',
  'co.kr', 'or.kr', 'ne.kr', 'ac.kr', 'go.kr',
  'com.ar', 'org.ar', 'gob.ar', 'edu.ar',
  'com.tr', 'org.tr', 'gov.tr', 'edu.tr',
  'co.id', 'or.id', 'web.id', 'ac.id', 'go.id',
  'com.my', 'org.my', 'gov.my', 'edu.my', 'net.my',
  'com.ph', 'org.ph', 'gov.ph', 'edu.ph', 'net.ph',
  'com.vn', 'net.vn', 'org.vn', 'edu.vn', 'gov.vn',
  'co.il', 'org.il', 'ac.il', 'gov.il', 'net.il',
  'com.eg', 'edu.eg', 'gov.eg', 'org.eg',
  'com.ng', 'org.ng', 'gov.ng', 'edu.ng',
  'com.pk', 'org.pk', 'gov.pk', 'edu.pk', 'net.pk',
  'com.bd', 'org.bd', 'gov.bd', 'edu.bd',
  'co.ke', 'or.ke', 'ac.ke', 'go.ke',
  'com.ua', 'org.ua', 'gov.ua', 'edu.ua',
  'com.pl', 'org.pl', 'gov.pl', 'edu.pl', 'net.pl',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'com.ru', 'org.ru', 'net.ru',
  'co.th', 'or.th', 'ac.th', 'go.th', 'in.th',
  'com.sa', 'edu.sa', 'gov.sa', 'org.sa', 'net.sa',
  'com.ae', 'ac.ae', 'gov.ae', 'org.ae', 'net.ae',
  'co.ao', 'co.bw', 'co.ck', 'co.cr', 'co.hu', 'co.im', 'co.je', 'co.ls',
  'com.co', 'com.ec', 'com.gh', 'com.gt', 'com.kw', 'com.lb', 'com.mm',
  'com.mt', 'com.ni', 'com.pa', 'com.pe', 'com.pr', 'com.py', 'com.qa',
  'com.sv', 'com.uy', 'com.ve', 'com.ye',
]);

function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function isIpOrLocal(host: string): boolean {
  if (!host) return true;
  if (host.includes(':')) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  return false;
}

/** Longest matching public suffix, or the last label when none match. */
export function publicSuffix(hostname: string): string {
  const host = normalizeHost(hostname);
  if (!host || isIpOrLocal(host)) return host;
  const labels = host.split('.').filter(Boolean);
  if (labels.length === 0) return host;
  for (let i = 0; i < labels.length - 1; i++) {
    const candidate = labels.slice(i).join('.');
    if (PUBLIC_SUFFIXES.has(candidate)) return candidate;
  }
  return labels[labels.length - 1] ?? host;
}

/**
 * eTLD+1. `undefined` for IPs, loopback, and a hostname that is itself a
 * public suffix (`vercel.app`, `co.uk`).
 */
export function registrableDomain(hostname: string): string | undefined {
  const host = normalizeHost(hostname);
  if (!host || isIpOrLocal(host)) return undefined;
  const suffix = publicSuffix(host);
  if (!suffix || host === suffix) return undefined;
  const rest = host.slice(0, host.length - suffix.length).replace(/\.$/, '');
  if (!rest) return undefined;
  const labels = rest.split('.').filter(Boolean);
  const owner = labels[labels.length - 1];
  if (!owner) return undefined;
  return `${owner}.${suffix}`;
}

export function sameRegistrableDomain(left: string, right: string): boolean {
  const a = registrableDomain(left);
  const b = registrableDomain(right);
  return Boolean(a && b && a === b);
}
