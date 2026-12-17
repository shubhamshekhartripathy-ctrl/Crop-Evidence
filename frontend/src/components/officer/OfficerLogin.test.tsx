// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  demoLogin: vi.fn(),
  setToken: vi.fn(),
  getToken: vi.fn(),
  clearToken: vi.fn(),
  listReports: vi.fn(),
  getReport: vi.fn(),
  patchStatus: vi.fn(),
}));

vi.mock("../../lib/officerApi", () => mocks);

import OfficerLogin from "./OfficerLogin";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("OfficerLogin", () => {
  it("shows the Demo Officer button only when VITE_DEMO_MODE=true", () => {
    vi.stubEnv("VITE_DEMO_MODE", "true");
    render(<OfficerLogin onLogin={() => {}} />);
    expect(screen.getByTestId("demo-login-button")).toBeTruthy();
  });

  it("hides the demo button when VITE_DEMO_MODE is not true", () => {
    vi.stubEnv("VITE_DEMO_MODE", "false");
    render(<OfficerLogin onLogin={() => {}} />);
    expect(screen.queryByTestId("demo-login-button")).toBeNull();

    vi.unstubAllEnvs();
    render(<OfficerLogin onLogin={() => {}} />);
    expect(screen.queryByTestId("demo-login-button")).toBeNull();
  });

  it("stores the JWT and calls onLogin after a successful sign-in", async () => {
    const onLogin = vi.fn();
    mocks.login.mockResolvedValue({
      status: 200,
      body: { access_token: "jwt-token", token_type: "bearer", role: "OFFICER", expires_in: 3600 },
    });
    render(<OfficerLogin onLogin={onLogin} />);

    fireEvent.change(screen.getByTestId("officer-username"), {
      target: { value: "chief" },
    });
    fireEvent.change(screen.getByTestId("officer-password"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByTestId("officer-signin"));

    await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
    expect(mocks.login).toHaveBeenCalledWith("chief", "secret");
    expect(mocks.setToken).toHaveBeenCalledWith("jwt-token");
  });

  it("shows an error and does not call onLogin on 401", async () => {
    const onLogin = vi.fn();
    mocks.login.mockResolvedValue({ status: 401, body: { detail: "nope" } });
    render(<OfficerLogin onLogin={onLogin} />);

    fireEvent.change(screen.getByTestId("officer-username"), {
      target: { value: "chief" },
    });
    fireEvent.change(screen.getByTestId("officer-password"), {
      target: { value: "wrong" },
    });
    fireEvent.click(screen.getByTestId("officer-signin"));

    await waitFor(() =>
      expect(screen.getByTestId("login-error").textContent).toContain(
        "Invalid username or password",
      ),
    );
    expect(onLogin).not.toHaveBeenCalled();
    expect(mocks.setToken).not.toHaveBeenCalled();
  });

  it("uses demo-login for the demo button", async () => {
    vi.stubEnv("VITE_DEMO_MODE", "true");
    const onLogin = vi.fn();
    mocks.demoLogin.mockResolvedValue({
      status: 200,
      body: { access_token: "demo-jwt", token_type: "bearer", role: "DEMO_OFFICER", expires_in: 3600 },
    });
    render(<OfficerLogin onLogin={onLogin} />);

    fireEvent.click(screen.getByTestId("demo-login-button"));
    await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
    expect(mocks.demoLogin).toHaveBeenCalledTimes(1);
    expect(mocks.setToken).toHaveBeenCalledWith("demo-jwt");
  });
});
