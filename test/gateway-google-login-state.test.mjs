import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { acceptGoogleLogin, startGoogleLogin } from '../hub/gateway/google-login-state.mjs';

function fixture() {
  const secret = randomBytes(32).toString('hex');
  const cookies = {};
  const res = {
    cookie(name, value, options) {
      assert.ok(name.startsWith('__Host-'));
      assert.equal(options.sameSite, 'lax');
      assert.equal(options.path, '/');
      assert.equal(options.httpOnly, true);
      assert.equal(options.secure, true);
      cookies[name] = value;
    },
    clearCookie(name) { delete cookies[name]; },
  };
  return {
    start: continuation => startGoogleLogin(res, continuation, secret, true),
    finish: state => acceptGoogleLogin({ query: { state }, cookies }, res, secret, null, true),
  };
}

test('each ordinary, invite and delegated Google login retains its own browser continuation', () => {
  const browser = fixture();
  const continuations = ['', 'demo-invite', 'mcp:fixture', 'native:fixture', 'scooling:https://s.example/auth/callback'];
  const states = continuations.map(browser.start);
  const separate = fixture();
  for (const state of states) assert.equal(separate.finish(state), null);
  for (const [index, state] of states.entries()) {
    assert.equal(browser.finish(state), continuations[index]);
    assert.equal(browser.finish(state), null);
  }
  assert.equal(browser.finish(undefined), null);
  assert.equal(browser.finish(''), null);
});

test('a Google sign-in that has timed out asks the browser to start again', t => {
  const startTime = Date.now();
  t.mock.method(Date, 'now', () => startTime);
  const browser = fixture();
  const state = browser.start('');
  Date.now.mock.mockImplementation(() => startTime + 601_000);
  assert.equal(browser.finish(state), null);
});
