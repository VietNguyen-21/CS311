import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AdlcDashboard } from "../src/components/AdlcDashboard.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows an ADLC load error until retry confirms the window is empty", async () => {
  const fetchMetrics = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: { code: "storage_unavailable" } }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ series: [] }));
  vi.stubGlobal("fetch", fetchMetrics);
  render(<AdlcDashboard sessionRuns={[]} selectedAdlcIdx={0} setSelectedAdlcIdx={vi.fn()} />);

  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByTestId("dev-adlc-empty")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
  expect(await screen.findByTestId("dev-adlc-empty")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(fetchMetrics).toHaveBeenCalledTimes(2);
});
