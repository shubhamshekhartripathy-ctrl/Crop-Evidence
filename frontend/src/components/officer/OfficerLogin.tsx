import { useState } from "react";
import { demoLogin, login, setToken, type TokenOut } from "../../lib/officerApi";

interface Props {
  onLogin: () => void;
}

/**
 * Officer sign-in. The Demo Officer button renders only when the build has
 * VITE_DEMO_MODE=true — the backend independently 404s demo-login when its
 * own DEMO_MODE is off, so a mismatch fails closed.
 */
export default function OfficerLogin({ onLogin }: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Read at render time (not module scope) so tests can vi.stubEnv it.
  const demoEnabled = import.meta.env.VITE_DEMO_MODE === "true";

  async function complete(result: { status: number; body: TokenOut | null }) {
    if (result.status === 200 && result.body?.access_token) {
      setToken(result.body.access_token);
      setError(null);
      onLogin();
      return;
    }
    if (result.status === 404) {
      setError("Demo login is not available on this deployment.");
    } else if (result.status === 0) {
      setError("Cannot reach the server. Check your connection.");
    } else {
      setError("Invalid username or password.");
    }
  }

  async function submitForm(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    await complete(await login(username, password));
    setBusy(false);
  }

  async function demo() {
    setBusy(true);
    await complete(await demoLogin());
    setBusy(false);
  }

  return (
    <div className="mx-auto max-w-sm rounded-lg border border-gray-200 bg-white p-6 shadow">
      <h1 className="text-xl font-bold text-teal-900">Officer sign in</h1>
      <p className="mt-1 text-sm text-gray-600">
        Crop Damage Evidence Companion — review console
      </p>

      <form onSubmit={submitForm} className="mt-4 space-y-3">
        <label className="block text-sm font-medium">
          Username
          <input
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2"
            data-testid="officer-username"
            required
          />
        </label>
        <label className="block text-sm font-medium">
          Password
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2"
            data-testid="officer-password"
            required
          />
        </label>
        {error && (
          <p
            role="alert"
            className="rounded-md bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800"
            data-testid="login-error"
          >
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="min-h-11 w-full rounded-md bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50"
          data-testid="officer-signin"
        >
          Sign in
        </button>
      </form>

      {demoEnabled && (
        <button
          type="button"
          onClick={() => void demo()}
          disabled={busy}
          className="mt-3 min-h-11 w-full rounded-md border border-teal-700 px-4 py-2 font-semibold text-teal-800 disabled:opacity-50"
          data-testid="demo-login-button"
        >
          Demo Officer Login
        </button>
      )}
    </div>
  );
}
