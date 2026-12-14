import type { Bindings } from '@/binding';
import { Github } from './github';

/**
 * Installation token of the records-repo GitHub App. Every handler uses this;
 * the old GITHUB_PAT is invalid and made /v1 return 500 with GitHub's error.
 */
export const getGithubAppToken = (env: Bindings): Promise<string> =>
  Github.createTokenforGitHubApp(
    env.GITHUB_APP_SECRET,
    env.GITHUB_APP_CLIENT_ID,
    env.GITHUB_APP_INSTALLATION_ID
  );
