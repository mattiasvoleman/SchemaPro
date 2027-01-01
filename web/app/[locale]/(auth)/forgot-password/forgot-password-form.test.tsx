import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ForgotPasswordForm } from "./forgot-password-form";

/**
 * The browser half of /forgot-password, rendered without an intl provider for
 * the same reason as login-form.test.tsx.
 */

const authMocks = vi.hoisted(() => ({
  resetPasswordForEmail: vi.fn(),
  unavailable: false,
}));

// The link client alone: a request through the browser's own client, which uses PKCE, would find no such export.
vi.mock("@/utils/supabase/client", () => ({
  createLinkClient: () => {
    if (authMocks.unavailable) throw new Error("chunk failed to load");
    return { auth: { resetPasswordForEmail: authMocks.resetPasswordForEmail } };
  },
}));

const labels = {
  sendResetLink: "Skicka länk",
  resetSent: "Finns det ett konto för adressen kommer ett mejl.",
  offline: "Inget skickades, ingen uppkoppling.",
  noAnswer: "Inget svar kom.",
  failed: "Något gick fel",
};

function form() {
  return (
    <ForgotPasswordForm
      updatePasswordPath="/sv/update-password"
      submitClassName="btn w-full"
      labels={labels}
    >
      <label htmlFor="email">E-post</label>
      <input id="email" name="email" type="email" />
    </ForgotPasswordForm>
  );
}

const renderForm = () => render(form());

async function requestLink(user = userEvent.setup()) {
  await user.type(screen.getByLabelText("E-post"), "larare@skola.se");
  await user.click(screen.getByRole("button", { name: "Skicka länk" }));
}

beforeEach(() => {
  authMocks.resetPasswordForEmail.mockReset();
  authMocks.unavailable = false;
});

// Also where a test failed half way.
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ForgotPasswordForm", () => {
  it("asks for a link back to this locale's update-password page and confirms it", async () => {
    authMocks.resetPasswordForEmail.mockResolvedValue({ error: null });
    renderForm();

    await requestLink();

    expect(await screen.findByText(labels.resetSent)).toBeInTheDocument();
    expect(authMocks.resetPasswordForEmail).toHaveBeenCalledWith("larare@skola.se", {
      redirectTo: `${window.location.origin}/sv/update-password`,
    });
    expect(screen.getByRole("status")).toHaveFocus();
  });

  it("confirms even when Supabase refuses, so the page never reveals who has an account", async () => {
    authMocks.resetPasswordForEmail.mockResolvedValue({
      error: { message: "User not found" },
    });
    renderForm();

    await requestLink();

    expect(await screen.findByText(labels.resetSent)).toBeInTheDocument();
  });

  it.each([429, 500, 502])("reads a %i like any other answer", async (status) => {
    authMocks.resetPasswordForEmail.mockResolvedValue({ error: { name: status === 502 ? "AuthRetryableFetchError" : "AuthApiError", status } });
    renderForm();

    await requestLink();

    expect(await screen.findByText(labels.resetSent)).toBeInTheDocument();
  });

  it.each([
    ["auth-js says the request got none", () => Promise.resolve({ error: { name: "AuthRetryableFetchError", status: 0 } })],
    ["the request throws", () => Promise.reject(new TypeError("fetch failed"))],
  ])("says no answer came where %s, and can be tried again at once", async (_, answer) => {
    authMocks.resetPasswordForEmail.mockImplementation(answer);
    renderForm();

    await requestLink();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.noAnswer);
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.queryByText(labels.resetSent)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skicka länk" })).toBeEnabled();
  });

  it("gives up after fifteen seconds without an answer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    authMocks.resetPasswordForEmail.mockReturnValue(new Promise(() => undefined));
    renderForm();
    await requestLink(userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }));

    await act(() => vi.advanceTimersByTimeAsync(15_000));

    expect(screen.getByRole("alert")).toHaveTextContent(labels.noAnswer);
  });

  it("sends nothing while the browser says it is offline", async () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    renderForm();

    await requestLink();

    expect(await screen.findByRole("alert")).toHaveTextContent(labels.offline);
    expect(authMocks.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("can send to an address typed while the one before was on its way", async () => {
    let answer: (value: { error: null }) => void = () => undefined;
    authMocks.resetPasswordForEmail.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderForm();
    const user = userEvent.setup();
    await requestLink(user);
    await user.type(screen.getByLabelText("E-post"), "x");

    await act(async () => answer({ error: null }));

    expect(await screen.findByText(labels.resetSent)).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Skicka länk" });
    expect(button).toBeEnabled();
    const held = (screen.getByLabelText("E-post") as HTMLInputElement).value;
    await user.click(button);
    expect(authMocks.resetPasswordForEmail).toHaveBeenCalledTimes(2);
    expect(authMocks.resetPasswordForEmail).toHaveBeenLastCalledWith(held, expect.anything());
    expect(held.endsWith("x")).toBe(true);
  });

  it("does not ask for the same address again for a minute", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    authMocks.resetPasswordForEmail.mockResolvedValue({ error: null });
    renderForm();
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await requestLink(user);
    await screen.findByText(labels.resetSent);
    const button = screen.getByRole("button", { name: "Skicka länk" });
    expect(button).toBeDisabled();

    // Another address is another mail.
    await user.type(screen.getByLabelText("E-post"), "x");
    expect(button).toBeEnabled();
    await user.type(screen.getByLabelText("E-post"), "{Backspace}");
    expect(button).toBeDisabled();

    // Auth's own limit is a minute: the button stays off through all of it.
    await act(() => vi.advanceTimersByTimeAsync(55_000));
    expect(button).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(button).toBeEnabled();
    await user.click(button);
    expect(authMocks.resetPasswordForEmail).toHaveBeenCalledTimes(2);
  });

  it("does not claim a link was sent when the client could not even load", async () => {
    authMocks.unavailable = true;
    renderForm();

    await requestLink();

    expect(await screen.findByText(labels.failed)).toBeInTheDocument();
    expect(screen.queryByText(labels.resetSent)).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Skicka länk" })).toBeEnabled(),
    );
  });

  it("is sent by post by a browser without the script, so that no e-mail address lands in the address", () => {
    // What the server sends, which is all the browser has until the script has run.
    const sent = document.createElement("div");
    sent.innerHTML = renderToStaticMarkup(form());

    expect(sent.querySelector("form")!.method).toBe("post");
  });
});
