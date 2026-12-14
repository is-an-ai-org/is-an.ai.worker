/**
 * Names reserved by is-an.ai/reserved.json (tiers R1_live, R2_critical,
 * R3_official_channel, version 2, updated 2026-08-31).
 * That file is the source of truth; keep this copy in sync when it changes.
 */
export const reservedSubdomains: readonly string[] = [
  '@',
  'www',
  'api',
  '_acme-challenge',
  '_a9ab750e916935c7640fcc445b3d680e.api',
  '_5e4bd9003d776452019cfc956b117f9a',
  'ns1',
  'ns2',
  'ns3',
  'ns4',
  'mx',
  'smtp',
  'mail',
  'imap',
  'pop',
  'spf',
  '_dmarc',
  '_domainkey',
  '_dkim',
  'admin',
  'console',
  'root',
  'auth',
  'login',
  'signin',
  'id',
  'sso',
  'oauth',
  'account',
  'accounts',
  'session',
  'token',
  '2fa',
  'mfa',
  'password',
  'reset',
  'verify',
  'verification',
  'secure',
  'pay',
  'payment',
  'billing',
  'checkout',
  'invoice',
  'abuse',
  'security',
  'support',
  'help',
  'official',
];

/** Names this worker blocked before reserved.json existed. */
const legacyBlackListedSubdomains = [
  'sync',
  'blog',
  'tunnel',
  'papers',
  'contact',
  'scheme',
  'docs',
  'status',
  'dashboard',
  'assets',
  'dev',
  '_github-challenge-is-an-ai',
  '_github-challenge-is-an-ai-org',
  '_vercel',
];

export const blackListedSubdomains: readonly string[] = [
  ...new Set([...reservedSubdomains, ...legacyBlackListedSubdomains]),
];

/**
 * A name is reserved when the whole name, or its top-level label (the label
 * directly under is-an.ai), is reserved: `admin` and `x.admin` both sit in the
 * `admin.is-an.ai` namespace.
 */
export const isReservedSubdomain = (name: string): boolean => {
  const lower = name.toLowerCase();
  const topLabel = lower.split('.').pop() ?? lower;
  return blackListedSubdomains.includes(lower) || blackListedSubdomains.includes(topLabel);
};

/**
 * @deprecated 더 이상 사용되지 않습니다. blackListedSubdomains는 향후 제거될 예정입니다.
 * 대신 validateSubdomainName 함수를 사용하세요.
 */
export const blackListedSubdomainRegexes = [/^_.*/];
