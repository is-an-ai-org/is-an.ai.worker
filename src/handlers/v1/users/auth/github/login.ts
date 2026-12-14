import { Context } from 'hono';
import { AppError, ErrorCode } from '@/utils/error';
import { nanoid } from 'nanoid';
import { AppType } from '@/binding';
import { setCookie } from 'hono/cookie';

const GITHUB_AUTH_URL = 'https://github.com/login/oauth/authorize';
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export const OAUTH_STATE_COOKIE = 'github_oauth_state';
export const OAUTH_COOKIE_PATH = '/v1/user/auth/github';

export async function handleGitHubLogin(c: Context<AppType>): Promise<Response> {
  try {
    const clientId = c.env.GITHUB_CLIENT_ID;
    const redirectUri = c.env.GITHUB_REDIRECT_URI;
    const clientType = c.req.query('client_type');
    // The web client generates a nonce, keeps it in sessionStorage and only
    // accepts a callback that echoes it back. That ties the token it stores to
    // a login this browser started.
    const rawNonce = c.req.query('nonce');
    const nonce = rawNonce && NONCE_PATTERN.test(rawNonce) ? rawNonce : undefined;
    const state = nanoid();

    const stateStore = c.get('stateStore');

    // Store state and clientType (valid for 1 minute)
    await stateStore.put(
      `oauth_state:${state}`,
      JSON.stringify({
        state,
        clientType,
        nonce,
        timestamp: Date.now(),
      }),
      { ttlSeconds: 60 }
    );

    // Bind the state to this browser: the callback rejects a state that did
    // not come with this cookie, so a callback URL started by someone else
    // cannot log this browser into their account.
    setCookie(c, OAUTH_STATE_COOKIE, state, {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: OAUTH_COOKIE_PATH,
      maxAge: 60 * 10,
    });

    // Redirect to GitHub OAuth page
    const authUrl = new URL(GITHUB_AUTH_URL);
    authUrl.searchParams.append('client_id', clientId);
    authUrl.searchParams.append('redirect_uri', redirectUri);
    authUrl.searchParams.append('state', state);
    authUrl.searchParams.append('scope', 'user:email');

    return c.redirect(authUrl.toString());
  } catch (error) {
    throw new AppError(500, ErrorCode.GITHUB_AUTH_ERROR, 'Failed to start GitHub login');
  }
}
