import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { AdlcMetricPoint, BriefRequest, PersonalSource, Profile, ProfileInput, RunSummary } from "../../src/api/types.ts";
import { DISCOVER_DEFAULT_INTERESTS } from "../../src/lib/discover.ts";
import { health, makeDiscoverResponse, makeResult, makeRetrieveResponse, sseForResult } from "../fixtures.ts";
import { defaultCorpusStats, expectNoHorizontalOverflow, gotoWorkbench, mockDiscover, mockHealth, openByok, railClick, usePageChecks, verifyFirstDiscoverCard } from "./workbench.ts";

const email = "account@example.invalid";
const accessToken = "wave2-access-token-fixture";
const refreshToken = "wave2-refresh-token-fixture";
const sessionKey = "sb-wave2-auth-token";
const authorization = `Bearer ${accessToken}`;
const result = makeResult();
const personalProfile = {
  ...result.profile,
  name: "Hồ sơ tài khoản",
  interests: ["học máy"],
  description: "",
  filters: { source_ids: ["82f800cb-bdfa-4a74-a4fa-c0de07653b43"], languages: ["vi"], content_kinds: ["abstract"] },
} satisfies typeof result.profile;
const personalSource: PersonalSource = {
  id: "82f800cb-bdfa-4a74-a4fa-c0de07653b43",
  kind: "rss",
  locator: "https://example.invalid/feed",
  retention_hours: 48,
  name: "Nguồn tài khoản",
  enabled: true,
  shared: false,
};
const savedRun: RunSummary = {
  run_id: result.run_id,
  created_at: result.created_at,
  status: "completed",
  supported_count: 2,
  contradicted_count: 1,
};

usePageChecks(test, [422, 503, "net::ERR_INTERNET_DISCONNECTED"]);

async function mockAuth(page: Page, appURL: string, account = {
  id: "21f800cb-bdfa-4a74-a4fa-c0de07653b43", email, accessToken,
}, dev = false, logoutStatus: 204 | 503 | "offline" = 204, logoutGate?: Promise<void>) {
  await page.route("https://wave2.invalid/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = {
      "access-control-allow-origin": appURL,
      "access-control-allow-headers": "authorization, apikey, content-type, x-client-info, x-supabase-api-version",
      "access-control-allow-methods": "GET, POST, OPTIONS",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    switch (url.pathname) {
      case "/auth/v1/otp":
        expect(request.method()).toBe("POST");
        expect(request.postDataJSON()).toMatchObject({ email, create_user: true });
        expect(url.searchParams.get("redirect_to")).toBe(`${appURL}/`);
        return route.fulfill({ json: {}, headers });
      case "/auth/v1/user":
        expect(request.headers().authorization).toBe(`Bearer ${account.accessToken}`);
        return route.fulfill({ json: { id: account.id, email: account.email }, headers });
      case "/auth/v1/logout":
        expect(request.method()).toBe("POST");
        expect(request.headers().authorization).toBe(authorization);
        await logoutGate;
        if (logoutStatus === "offline") return route.abort("internetdisconnected");
        return route.fulfill({ status: logoutStatus, headers });
      default:
        throw new Error(`Unexpected auth endpoint: ${url.pathname}`);
    }
  });
  await page.route("**/api/health", (route) =>
    route.fulfill({ json: { ...health(dev), auth: { enabled: true } } }));
  await page.route("**/api/corpus/stats", (route) =>
    route.fulfill({ json: defaultCorpusStats }));
  await mockDiscover(page);
}

function magicLink(token = accessToken) {
  return `/?callback=1#${new URLSearchParams({
    access_token: token, refresh_token: refreshToken,
    expires_in: "3600", token_type: "bearer", type: "magiclink",
  })}`;
}

async function mockProfileEdits(page: Page, profile: Profile) {
  const writes: ProfileInput[] = [];
  await page.route("**/api/me/profile", (route) => {
    if (route.request().method() === "PUT") {
      const saved = route.request().postDataJSON() as ProfileInput;
      writes.push(saved);
      return route.fulfill({ json: saved });
    }
    return route.fulfill({ json: [profile] });
  });
  await page.route("**/api/me/sources", (route) => route.fulfill({ json: [personalSource] }));
  await page.route("**/api/me/runs?*", (route) => route.fulfill({ json: { items: [], next_cursor: null } }));
  return writes;
}

function expectDiscoverProfile(url: string, profile: Profile) {
  const params = new URL(url).searchParams;
  expect(params.getAll("interest")).toEqual(profile.interests);
  expect(params.getAll("exclude")).toEqual(profile.excluded_topics);
  expect(params.getAll("source_id")).toEqual(profile.filters.source_ids);
  expect(params.getAll("language")).toEqual(profile.filters.languages);
  expect(params.getAll("content_kind")).toEqual(profile.filters.content_kinds);
}

test("a saved profile named discover-default keeps its own identity in edits and all three requests", async ({ page, baseURL }) => {
  await mockAuth(page, baseURL!);
  const saved = {
    ...personalProfile,
    id: "discover-default",
    excluded_topics: ["marketing"],
    filters: { ...personalProfile.filters, languages: ["vi", "en"] },
  };
  const writes = await mockProfileEdits(page, saved);
  await page.route("**/api/briefs/stream", (route) =>
    route.fulfill({ contentType: "text/event-stream", body: sseForResult(result) }));
  const initial = page.waitForRequest((request) =>
    new URL(request.url()).pathname === "/api/discover" && request.headers().authorization === authorization);
  await page.goto(magicLink());
  expectDiscoverProfile((await initial).url(), saved);
  await railClick(page, "rail-nav-profile");
  const remoteCard = page.getByTestId("profile-card-discover-default");
  const defaultCard = page.getByTestId("discover-default-profile-card");
  await expect(remoteCard).toHaveClass(/\bis-active\b/);
  await expect(defaultCard).not.toHaveClass(/\bis-active\b/);
  await expect(page.locator(".profile-card.is-active")).toHaveCount(1);
  const exclude = remoteCard.getByRole("textbox", { name: /Thêm từ khóa loại trừ/ });
  await exclude.fill("outside");
  const savedResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/me/profile") && response.request().method() === "PUT");
  await exclude.press("Enter");
  expect((await savedResponse).ok()).toBe(true);
  const afterEdit = { ...saved, excluded_topics: ["marketing", "outside"] };
  expect(writes).toEqual([afterEdit]);
  await expect(remoteCard).toHaveClass(/\bis-active\b/);
  await expect(page.locator(".profile-card.is-active")).toHaveCount(1);

  await railClick(page, "rail-nav-discover");
  await expect(page.getByTestId("discover-grid")).toBeVisible();
  const changed = page.waitForRequest((request) => new URL(request.url()).searchParams.get("topic") === "all");
  await page.getByTestId("topic-pill-all").click();
  expectDiscoverProfile((await changed).url(), afterEdit);
  const mobile = page.getByTestId("mobile-search-btn");
  await (await mobile.isVisible() ? mobile : page.getByTestId("rail-search-trigger")).click();
  await page.getByTestId("search-query-input").fill("RAG");
  const search = page.waitForRequest("**/api/retrieve");
  await page.getByTestId("search-submit-btn").click();
  expect((await search).postDataJSON().profile).toEqual(afterEdit);
  await page.getByTestId("search-select-a_disc_1").check();
  const verify = page.waitForRequest("**/api/briefs/stream");
  await page.getByTestId("search-verify-selected-btn").click();
  expect((await verify).postDataJSON().profile).toEqual(afterEdit);
  await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
});

test("editing Mặc định activates a copy only when Mặc định was selected", async ({ page, baseURL }) => {
  await mockAuth(page, baseURL!);
  const restricted = { ...personalProfile, id: "remote-restricted", excluded_topics: ["marketing"] };
  const writes = await mockProfileEdits(page, restricted);
  await page.goto(magicLink());
  await expect(page.getByTestId("discover-grid")).toBeVisible();
  await railClick(page, "rail-nav-profile");
  const defaultCard = page.getByTestId("discover-default-profile-card");
  const remoteCard = page.getByTestId(`profile-card-${restricted.id}`);
  const interest = defaultCard.getByRole("textbox", { name: /Thêm chủ đề quan tâm/ });

  const editDefault = async (text: string) => {
    await interest.fill(text);
    const save = page.waitForResponse((response) =>
      response.url().endsWith("/api/me/profile") && response.request().method() === "PUT");
    await interest.press("Enter");
    expect((await save).ok()).toBe(true);
  };
  await expect(remoteCard).toHaveClass(/\bis-active\b/);
  await editDefault("inactive tools");
  expect(writes[0].id).toBeTruthy();
  expect(writes[0].interests).toEqual([...DISCOVER_DEFAULT_INTERESTS, "inactive tools"]);
  await expect(page.getByTestId(`profile-card-${writes[0].id}`)).not.toHaveClass(/\bis-active\b/);
  await expect(remoteCard).toHaveClass(/\bis-active\b/);
  await railClick(page, "rail-nav-discover");
  const changed = page.waitForRequest((request) => new URL(request.url()).searchParams.get("topic") === "all");
  await page.getByTestId("topic-pill-all").click();
  expectDiscoverProfile((await changed).url(), restricted);

  await railClick(page, "rail-nav-profile");
  await defaultCard.getByRole("button", { name: "Chọn hồ sơ này" }).click();
  await expect(defaultCard).toHaveClass(/\bis-active\b/);
  await editDefault("active tools");
  expect(writes[1].id).not.toBe(writes[0].id);
  expect(writes[1].interests).toEqual([...DISCOVER_DEFAULT_INTERESTS, "active tools"]);
  await expect(page.getByTestId(`profile-card-${writes[1].id}`)).toHaveClass(/\bis-active\b/);
  await expect(remoteCard).not.toHaveClass(/\bis-active\b/);
  await expect(page.locator(".profile-card.is-active")).toHaveCount(1);
});

test("a mixed account can read both profiles and repair the oversized row by its saved ID", async ({ page, baseURL }) => {
  await mockAuth(page, baseURL!);
  const repaired: Profile = {
    ...personalProfile,
    id: "legacy-remote",
    name: "Hồ sơ cũ",
    interests: ["RAG", ...Array.from({ length: 29 }, (_, index) => `topic-${index}`)],
    excluded_topics: Array.from({ length: 30 }, (_, index) => `blocked-${index}`),
    filters: {
      source_ids: [personalSource.id, ...Array.from({ length: 49 }, (_, index) => `source-${index}`)],
      languages: ["vi", "en", ...Array.from({ length: 48 }, (_, index) => `code-${index}`)],
      content_kinds: ["full_text", "abstract", "feed_summary", "release_notes"],
    },
  };
  let savedLegacy = {
    ...repaired,
    filters: {
      ...repaired.filters,
      source_ids: [...repaired.filters.source_ids, "legacy-unlisted"],
      languages: [...repaired.filters.languages, "legacy-code"],
    },
  };
  const writes: ProfileInput[] = [];
  await page.route("**/api/me/profile", (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      writes.push(body);
      expect(body).toEqual(repaired);
      savedLegacy = body;
      return route.fulfill({ json: body });
    }
    return route.fulfill({ json: [personalProfile, savedLegacy] });
  });
  await page.route("**/api/me/sources", (route) => route.fulfill({ json: [personalSource] }));
  await page.route("**/api/me/runs?*", (route) => route.fulfill({ json: { items: [], next_cursor: null } }));
  const authenticatedFeeds: string[] = [];
  await page.route("**/api/discover?*", (route) => {
    if (route.request().headers().authorization === authorization) authenticatedFeeds.push(route.request().url());
    return route.fulfill({ json: makeDiscoverResponse() });
  });
  const searches: ProfileInput[] = [];
  const verified: ProfileInput[] = [];
  await page.route("**/api/retrieve", (route) => {
    const { profile, query } = route.request().postDataJSON();
    searches.push(profile);
    return route.fulfill({ json: makeRetrieveResponse(query) });
  });
  await page.route("**/api/briefs/stream", (route) => {
    verified.push(route.request().postDataJSON().profile);
    return route.fulfill({ contentType: "text/event-stream", body: sseForResult(result) });
  });
  await page.goto(magicLink());
  await expect(page.getByTestId("discover-grid")).toBeVisible();
  expect(authenticatedFeeds).toHaveLength(1);
  expectDiscoverProfile(authenticatedFeeds[0], personalProfile);
  await railClick(page, "rail-nav-profile");
  const validCard = page.getByTestId(`profile-card-${personalProfile.id}`);
  const legacyCard = page.getByTestId(`profile-card-${repaired.id}`);
  await expect(validCard).toHaveClass(/\bis-active\b/);
  await expect(legacyCard.getByRole("status")).toContainText("cần chỉnh sửa");
  await expect(legacyCard).toContainText(savedLegacy.filters.source_ids.join(", "));
  await expect(legacyCard).toContainText(savedLegacy.filters.languages.join(", "));
  await legacyCard.getByRole("button", { name: "Chọn hồ sơ này" }).click();
  await expect(legacyCard).toHaveClass(/\bis-active\b/);
  const openSearch = async () => {
    const mobile = page.getByTestId("mobile-search-btn");
    await (await mobile.isVisible() ? mobile : page.getByTestId("rail-search-trigger")).click();
  };
  await openSearch();
  await page.getByTestId("search-query-input").fill("RAG");
  await expect(page.getByTestId("search-submit-btn")).toBeDisabled();
  await page.getByTestId("search-query-input").press("Enter");
  await page.getByTestId("search-panel-close").click();
  expect(searches).toEqual([]);
  expect(verified).toEqual([]);
  expect(authenticatedFeeds).toHaveLength(1);

  await legacyCard.getByRole("button", { name: "Chỉnh sửa bộ lọc" }).click();
  const drawer = page.getByTestId("personalize-drawer");
  await drawer.getByRole("button", { name: "Gỡ legacy-unlisted" }).click();
  await page.getByTestId("personalize-apply-btn").click();
  await expect(page.getByTestId("personalize-validation-error")).toContainText("50 ngôn ngữ");
  expect(writes).toEqual([]);
  expect(authenticatedFeeds).toHaveLength(1);
  await drawer.getByRole("button", { name: "Gỡ legacy-code" }).click();
  await page.getByTestId("personalize-apply-btn").click();
  await expect(drawer).toBeHidden();
  await expect(legacyCard.getByRole("status")).toHaveCount(0);
  expect(writes).toEqual([repaired]);
  const rows = await page.evaluate(async (token) =>
    (await fetch("/api/me/profile", { headers: { Authorization: token } })).json(), authorization);
  expect(rows).toEqual([personalProfile, repaired]);
  await expect.poll(() => authenticatedFeeds.length).toBe(2);
  expectDiscoverProfile(authenticatedFeeds[1], repaired);
  await openSearch();
  await page.getByTestId("search-submit-btn").click();
  await page.getByTestId("search-select-a_disc_1").check();
  expect(searches).toEqual([repaired]);
  await page.getByTestId("search-verify-selected-btn").click();
  await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
  expect(verified).toEqual([repaired]);
});

test("the drawer counts retained IDs and waits for a successful PUT before activating a replacement", async ({ page, baseURL }) => {
  await mockAuth(page, baseURL!);
  const shared = defaultCorpusStats.sources[0];
  const extra = defaultCorpusStats.sources[1];
  const owned = { ...personalSource, kind: shared.kind, locator: shared.locator };
  const retained = Array.from({ length: 48 }, (_, index) => `uncatalogued-${index}`);
  const profile = {
    ...personalProfile,
    interests: ["RAG", ...Array.from({ length: 29 }, (_, index) => `interest-${index}`)],
    excluded_topics: Array.from({ length: 30 }, (_, index) => `exclude-${index}`),
    filters: { ...personalProfile.filters, source_ids: [owned.id, shared.source_id, ...retained] },
  };
  const replacement = {
    ...profile,
    filters: { ...profile.filters, source_ids: [owned.id, shared.source_id, ...retained.slice(1), extra.source_id] },
  };
  const writes: ProfileInput[] = [];
  let releaseRejection!: () => void;
  const pending = new Promise<void>((resolve) => { releaseRejection = resolve; });
  await page.route("**/api/me/profile", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      writes.push(body);
      expect(body).toEqual(replacement);
      if (writes.length === 1) {
        await pending;
        return route.fulfill({ status: 503, json: { error: { code: "storage_unavailable", message: "Offline" } } });
      }
      return route.fulfill({ json: body });
    }
    return route.fulfill({ json: [profile] });
  });
  await page.route("**/api/me/sources", (route) => route.fulfill({ json: [owned] }));
  await page.route("**/api/me/runs?*", (route) => route.fulfill({ json: { items: [], next_cursor: null } }));
  const feeds: string[] = [];
  await page.route("**/api/discover?*", (route) => {
    if (route.request().headers().authorization === authorization) feeds.push(route.request().url());
    return route.fulfill({ json: makeDiscoverResponse() });
  });
  await page.goto(magicLink());
  await expect(page.getByTestId("discover-grid")).toBeVisible();
  const initial = feeds.length;
  expectDiscoverProfile(feeds[initial - 1], profile);
  await page.getByTestId("personalize-btn").click();
  const drawer = page.getByTestId("personalize-drawer");
  const extraCheckbox = page.getByTestId(`personalize-source-${extra.source_id}`).getByRole("checkbox");
  await expect(page.getByTestId(`personalize-source-${owned.id}`).getByRole("checkbox")).toBeChecked();
  const validation = page.getByTestId("personalize-validation-error");
  await page.getByTestId("personalize-interest-input").fill("overflow-interest");
  await page.getByTestId("personalize-interest-add-btn").click();
  await expect(validation).toContainText("30 chủ đề quan tâm");
  await page.getByTestId("personalize-exclude-input").fill("overflow-exclude");
  await page.getByTestId("personalize-exclude-add-btn").click();
  await expect(validation).toContainText("30 chủ đề loại trừ");
  await extraCheckbox.click();
  await expect(extraCheckbox).not.toBeChecked();
  await expect(validation).toContainText("50 mã nguồn");
  expect(writes).toHaveLength(0);
  expect(feeds).toHaveLength(initial);

  await drawer.getByRole("button", { name: "Gỡ uncatalogued-0", exact: true }).click();
  await extraCheckbox.check();
  await expect(drawer).toContainText("50/50 nguồn");
  const apply = page.getByTestId("personalize-apply-btn");
  const rejection = page.waitForResponse((response) => response.url().endsWith("/api/me/profile") && response.status() === 503);
  try {
    await apply.click();
    await expect(apply).toBeDisabled();
    await expect(page.getByTestId("discover-grid")).toBeVisible();
    expect(feeds).toHaveLength(initial);
  } finally {
    releaseRejection();
  }
  await rejection;
  await expect(apply).toBeEnabled();
  await expect(drawer).toBeVisible();
  await expect(extraCheckbox).toBeChecked();
  await expect(page.getByTestId("discover-grid")).toBeVisible();
  expect(feeds).toHaveLength(initial);

  await apply.click();
  await expect(drawer).toBeHidden();
  await expect.poll(() => feeds.length).toBe(initial + 1);
  expectDiscoverProfile(feeds.at(-1)!, replacement);
  expect(writes).toEqual([replacement, replacement]);
});

test("profile recovery survives a successful source write and retains drafts while unavailable", async ({ page, baseURL }) => {
  await mockAuth(page, baseURL!);
  let releaseProfile!: () => void;
  const gate = new Promise<void>((resolve) => { releaseProfile = resolve; });
  let attempts = 0;
  let profileWrites = 0;
  await page.route("**/api/me/profile", async (route) => {
    if (route.request().method() === "PUT") {
      profileWrites++;
      return route.fulfill({ json: personalProfile });
    }
    if (++attempts === 1) {
      await gate;
      return route.fulfill({ status: 503, json: { error: { code: "storage_unavailable", message: "Offline" } } });
    }
    return route.fulfill({ json: [personalProfile] });
  });
  await page.route("**/api/me/sources", (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 201, json: { ...personalSource, enabled: false } })
    : route.fulfill({ json: [personalSource] }));
  await page.route("**/api/me/runs?*", (route) => route.fulfill({ json: { items: [], next_cursor: null } }));

  const requested = page.waitForRequest("**/api/me/profile");
  try {
    await page.goto(magicLink());
    await requested;
    await railClick(page, "rail-nav-profile");
    const profile = page.getByTestId("discover-default-profile-card");
    const draft = profile.getByRole("textbox", { name: "Thêm từ khóa loại trừ cho Mặc định" });
    const add = profile.getByRole("button", { name: "Thêm loại trừ", exact: true });
    const choose = page.getByTestId("profile-card-infra-sec").getByRole("button", { name: "Chọn hồ sơ này" });
    await draft.fill("marketing");
    for (const failed of [false, true]) {
      if (failed) {
        releaseProfile();
        await expect(page.getByTestId("profile-sync-error")).toBeVisible();
      }
      await expect(add).toBeDisabled();
      await expect(choose).toBeDisabled();
      await draft.press("Enter");
      await expect(draft).toHaveValue("marketing");
      await expect(page.getByText(/Đã thêm loại trừ/)).toHaveCount(0);
      expect(profileWrites).toBe(0);
    }

    await railClick(page, "rail-nav-sources");
    const toggled = page.waitForResponse((response) =>
      response.url().endsWith("/api/me/sources") && response.request().method() === "POST");
    await page.getByTestId(`toggle-source-me-${personalSource.id}`).click();
    expect((await toggled).status()).toBe(201);
    await railClick(page, "rail-nav-discover");
    const error = page.getByTestId("discover-error");
    await expect(error).toBeVisible();
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await error.getByRole("button", { name: "Thử lại" }).click();
    await expect(page.getByTestId("discover-grid")).toBeVisible();
    expect(attempts).toBe(2);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
  } finally {
    releaseProfile();
  }
});

test("saving the first inactive preset cannot change the current Discover and verification profile", async ({ page, baseURL }) => {
  await mockAuth(page, baseURL!);
  let saved: ProfileInput | null = null;
  await page.route("**/api/me/profile", (route) => {
    if (route.request().method() === "PUT") {
      saved = route.request().postDataJSON() as ProfileInput;
      return route.fulfill({ json: saved });
    }
    return route.fulfill({ json: saved ? [saved] : [] });
  });
  await page.route("**/api/me/sources", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/me/runs?*", (route) => route.fulfill({ json: { items: [], next_cursor: null } }));
  await page.route("**/api/briefs/stream", (route) =>
    route.fulfill({ contentType: "text/event-stream", body: sseForResult(result) }));
  await page.goto(magicLink());
  await expect(page.getByTestId("discover-grid")).toBeVisible();
  await railClick(page, "rail-nav-profile");
  await expect(page.getByTestId("discover-default-profile-card")).toContainText("Đang kích hoạt");
  const draft = page.getByTestId("profile-card-infra-sec").getByRole("textbox", { name: /Thêm từ khóa loại trừ/ });
  await draft.fill("outside");
  const write = page.waitForResponse((response) =>
    response.url().endsWith("/api/me/profile") && response.request().method() === "PUT");
  await draft.press("Enter");
  expect((await write).ok()).toBe(true);
  expect(saved).toMatchObject({ id: "infra-sec", excluded_topics: expect.arrayContaining(["outside"]) });
  await expect(page.getByTestId("discover-default-profile-card")).toContainText("Đang kích hoạt");

  await railClick(page, "rail-nav-discover");
  const topicChange = page.waitForRequest((request) => new URL(request.url()).searchParams.get("topic") === "all");
  await page.getByTestId("topic-pill-all").click();
  const params = new URL((await topicChange).url()).searchParams;
  expect(params.getAll("interest")).toEqual([...DISCOVER_DEFAULT_INTERESTS]);
  expect(params.getAll("exclude")).toEqual([]);
  expect(params.getAll("source_id")).toEqual([]);

  const mobile = page.getByTestId("mobile-search-btn");
  await (await mobile.isVisible() ? mobile : page.getByTestId("rail-search-trigger")).click();
  await page.getByTestId("search-query-input").fill("RAG");
  const retrieve = page.waitForRequest("**/api/retrieve");
  await page.getByTestId("search-submit-btn").click();
  const searched = (await retrieve).postDataJSON().profile;
  expect(searched).toMatchObject({ name: "Mặc định", interests: DISCOVER_DEFAULT_INTERESTS, excluded_topics: [] });
  await page.getByTestId("search-select-a_disc_1").check();
  const verify = page.waitForRequest("**/api/briefs/stream");
  await page.getByTestId("search-verify-selected-btn").click();
  expect((await verify).postDataJSON().profile).toEqual(searched);
});

for (const partialCatalog of [false, true]) {
  test(`keeps the first saved profile and owned source selection through Apply and reload (partial catalog: ${partialCatalog})`, async ({ page, baseURL }) => {
    await mockAuth(page, baseURL!);
    const shared = defaultCorpusStats.sources[0];
    const owned = { ...personalSource, kind: shared.kind, locator: shared.locator };
    const profile = {
      ...personalProfile,
      id: "remote-only",
      excluded_topics: ["marketing"],
      filters: { ...personalProfile.filters, languages: ["vi", "en"] },
    };
    const expectedProfile = {
      id: profile.id, interests: profile.interests, excluded_topics: profile.excluded_topics, filters: profile.filters,
    };
    let releaseProfile!: () => void;
    const profileGate = new Promise<void>((resolve) => { releaseProfile = resolve; });
    const discoveries: URL[] = [];
    const searches: ProfileInput[] = [];
    const briefs: BriefRequest[] = [];
    await page.route("**/api/me/profile", async (route) => {
      expect(route.request().headers().authorization).toBe(authorization);
      if (route.request().method() === "PUT") {
        expect(route.request().postDataJSON()).toMatchObject(expectedProfile);
        return route.fulfill({ json: profile });
      }
      await profileGate;
      return route.fulfill({ json: [profile] });
    });
    await page.route("**/api/me/sources", (route) => partialCatalog
      ? route.fulfill({ status: 503, json: { error: { code: "storage_unavailable", message: "Offline" } } })
      : route.fulfill({ json: [owned] }));
    await page.route("**/api/me/runs?*", (route) => route.fulfill({ json: { items: [], next_cursor: null } }));
    await page.route("**/api/discover?*", (route) => {
      if (route.request().headers().authorization === authorization) discoveries.push(new URL(route.request().url()));
      return route.fulfill({ json: makeDiscoverResponse() });
    });
    await page.route("**/api/retrieve", (route) => {
      expect(route.request().headers().authorization).toBe(authorization);
      const body = route.request().postDataJSON();
      searches.push(body.profile);
      return route.fulfill({ json: makeRetrieveResponse(body.query) });
    });
    await page.route("**/api/briefs/stream", (route) => {
      expect(route.request().headers().authorization).toBe(authorization);
      briefs.push(route.request().postDataJSON());
      return route.fulfill({ contentType: "text/event-stream", body: sseForResult(result) });
    });

    const initialProfile = page.waitForRequest("**/api/me/profile");
    await page.goto(magicLink());
    await initialProfile;
    try {
      const search = page.getByTestId("mobile-search-btn");
      if (await search.isVisible()) await search.click();
      else await page.getByTestId("rail-search-trigger").click();
      await page.getByTestId("search-query-input").fill("RAG");
      await expect(page.getByTestId("search-submit-btn")).toBeDisabled();
      expect(discoveries).toHaveLength(0);
      expect(searches).toHaveLength(0);
      await page.getByTestId("search-panel-close").click();
    } finally {
      releaseProfile();
    }

    await expect(page.getByTestId("discover-grid")).toBeVisible();
    await expect.poll(() => discoveries.length).toBe(1);
    expect(discoveries[0].searchParams.getAll("interest")).toEqual(profile.interests);
    await page.getByTestId("personalize-btn").click();
    const visibleId = partialCatalog ? shared.source_id : owned.id;
    const option = page.getByTestId(`personalize-source-${visibleId}`).getByRole("checkbox");
    if (partialCatalog) await expect(option).not.toBeChecked();
    else {
      await expect(option).toBeChecked();
      await expect(page.getByTestId(`personalize-source-${shared.source_id}`)).toHaveCount(0);
    }
    const languages = page.getByTestId("article-lang-selection");
    await expect(languages.getByText("vi", { exact: true })).toBeVisible();
    await expect(languages.getByText("en", { exact: true })).toBeVisible();
    const saved = page.waitForResponse((response) =>
      response.url().endsWith("/api/me/profile") && response.request().method() === "PUT");
    await page.getByTestId("output-lang-en").click();
    await page.getByTestId("personalize-apply-btn").click();
    expect((await saved).ok()).toBe(true);
    await expect.poll(() => discoveries.length).toBe(2);
    const params = discoveries[1].searchParams;
    expect(params.getAll("interest")).toEqual(profile.interests);
    expect(params.getAll("exclude")).toEqual(profile.excluded_topics);
    expect(params.getAll("source_id")).toEqual([owned.id]);
    expect(params.getAll("language")).toEqual(["vi", "en"]);
    expect(params.getAll("content_kind")).toEqual(["abstract"]);

    const searchAndCheckProfile = async () => {
      const search = page.getByTestId("mobile-search-btn");
      if (await search.isVisible()) await search.click();
      else await page.getByTestId("rail-search-trigger").click();
      await page.getByTestId("search-query-input").fill("RAG");
      await page.getByTestId("search-submit-btn").click();
      await expect(page.getByTestId("search-hit-a_disc_1")).toBeVisible();
      expect(searches.at(-1)).toMatchObject(expectedProfile);
    };
    await searchAndCheckProfile();
    await page.getByTestId("search-select-a_disc_1").check();
    await page.getByTestId("search-verify-selected-btn").click();
    await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
    expect(briefs[0]).toMatchObject({ profile: expectedProfile, article_ids: ["a_disc_1"], options: { language: "en" } });

    await page.reload();
    await expect(page.getByTestId("discover-grid")).toBeVisible();
    await searchAndCheckProfile();
    expect(searches).toHaveLength(2);
  });
}

test("switching accounts clears private account state while the new profile loads", async ({ page, context, baseURL }) => {
  const nextAccount = { id: "31f800cb-bdfa-4a74-a4fa-c0de07653b43",
    email: "next@example.invalid", accessToken: "next-account-fixture" };
  await mockAuth(page, baseURL!);
  let finishNext!: () => void;
  const pendingNext = new Promise<void>((resolve) => { finishNext = resolve; });
  let finishPrevious!: () => void;
  const pendingPrevious = new Promise<void>((resolve) => { finishPrevious = resolve; });
  await context.route("**/api/me/**", async (route) => {
    if (route.request().headers().authorization === `Bearer ${nextAccount.accessToken}`) {
      await pendingNext;
      await route.fulfill({ status: 503, json: { code: "storage_unavailable" } }).catch(() => {});
      return;
    }
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (url.searchParams.has("cursor") || route.request().method() === "POST") {
      await pendingPrevious;
      await route.fulfill({ json: path.endsWith("/sources") ? personalSource
        : { items: [{ ...savedRun, run_id: "run_prior_page" }], next_cursor: null } }).catch(() => {});
      return;
    }
    await route.fulfill({ json: path.endsWith("/profile") ? [personalProfile]
      : path.endsWith("/sources") ? [personalSource] : { items: [savedRun], next_cursor: "previous-page" } });
  });
  const other = await context.newPage();
  await mockAuth(other, baseURL!, nextAccount);
  try {
    await page.goto(magicLink());
    await railClick(page, "rail-nav-sources");
    await expect(page.getByText(personalSource.name, { exact: true })).toBeVisible();
    const saving = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/me/sources"));
    await page.getByTestId(`toggle-source-me-${personalSource.id}`).click();
    await saving;
    await railClick(page, "rail-nav-profile");
    await page.getByRole("tab", { name: /Lịch sử phiên/ }).click();
    const paging = page.waitForRequest((request) => new URL(request.url()).searchParams.has("cursor"));
    await page.getByTestId("server-history-load-more").click();
    await paging;
    await railClick(page, "rail-nav-sources");
    await other.goto(magicLink(nextAccount.accessToken));
    await expect(page.getByTestId("rail-account-btn")).toHaveAttribute("aria-label", /next@example.invalid/);
    await railClick(page, "rail-account-btn");
    await expect(page.getByTestId("auth-user-email")).toHaveText(nextAccount.email);
    await page.keyboard.press("Escape");
    await expect(page.getByText(personalSource.name, { exact: true })).toHaveCount(0);
    finishPrevious();
    await railClick(page, "rail-nav-profile");
    await expect(page.getByText(personalProfile.name, { exact: true })).toHaveCount(0);
    finishNext();
    await expect(page.getByTestId("profile-sync-error")).toBeVisible();
    await expect(page.getByText(personalProfile.name, { exact: true })).toHaveCount(0);
    await page.getByRole("tab", { name: /Lịch sử phiên/ }).click();
    await expect(page.getByTestId("server-history-item-run_prior_page")).toHaveCount(0);
  } finally {
    finishPrevious();
    finishNext();
    await other.close();
  }
});

for (const status of [503, "offline"] as const) {
  test(`local sign-out survives a reload when remote revocation fails (${status})`, async ({ page, baseURL }) => {
    await mockAuth(page, baseURL!, undefined, false, status);
    await mockAccount(page);
    await page.goto(magicLink());
    await expect(page.getByTestId("rail-account-btn")).toBeAttached();
    await railClick(page, "rail-account-btn");
    await page.getByTestId("auth-signout-btn").click();
    await expect(page.getByTestId("toast-host")).toContainText("Chưa thể thu hồi phiên");
    await page.reload();
    await expect(page.getByTestId("rail-auth-btn")).toBeAttached();
  });
}

for (const status of [204, 503] as const) {
  test(`late logout ${status} preserves the anonymous brief, history and draft`, async ({ page, baseURL }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await mockAuth(page, baseURL!, undefined, false, status, gate);
    await mockAccount(page);
    await page.route("**/api/briefs/stream", (route) => {
      expect(route.request().headers().authorization).toBeUndefined();
      return route.fulfill({ contentType: "text/event-stream", body: sseForResult(result) });
    });
    try {
      await page.goto(magicLink());
      await expect(page.getByTestId("rail-account-btn")).toBeAttached();
      await railClick(page, "rail-account-btn");
      await page.getByTestId("auth-signout-btn").click();
      await expect(page.getByTestId("rail-auth-btn")).toBeAttached();
      await verifyFirstDiscoverCard(page);
      const claim = page.getByTestId("claim-cl_supported");
      await expect(claim).toBeVisible();
      await railClick(page, "rail-nav-profile");
      const draft = page.getByTestId("profile-card-ai-rag")
        .getByRole("textbox", { name: /Thêm chủ đề quan tâm/ });
      await draft.fill("Chủ đề của phiên ẩn danh");
      release();
      await expect(page.getByTestId("toast-host")).toContainText(
        status === 204 ? "Bạn có thể tiếp tục ở chế độ ẩn danh" : "Chưa thể thu hồi phiên",
      );
      await expect(draft).toHaveValue("Chủ đề của phiên ẩn danh");
      await page.getByRole("tab", { name: /Lịch sử phiên/ }).click();
      await expect(page.getByTestId(`history-item-${result.run_id}`)).toBeVisible();
      await page.getByTestId(`history-restore-${result.run_id}`).click();
      await expect(claim).toBeVisible();
    } finally {
      release();
    }
  });
}

function followedSources(enabled: number): PersonalSource[] {
  return Array.from({ length: 6 }, (_, i) => ({
    ...personalSource,
    id: `82f800cb-bdfa-4a74-a4fa-${String(i).padStart(12, "0")}`,
    name: `Nguồn riêng ${i + 1}`,
    locator: `https://source-${i}.invalid/feed`,
    enabled: i < enabled,
  }));
}

for (const firstStatus of [201, 503] as const) {
  test(`pending activation reserves the last slot until POST ${firstStatus}`, async ({ page, baseURL }) => {
    const sources = followedSources(4);
    const writes: { locator: string; enabled: boolean }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let releaseAdd!: () => void;
    const addGate = new Promise<void>((resolve) => { releaseAdd = resolve; });
    await mockAuth(page, baseURL!);
    await mockAccount(page);
    await page.route("**/api/me/sources", async (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: sources });
      const input = route.request().postDataJSON();
      writes.push(input);
      if (writes.length === 1) {
        await gate;
        if (firstStatus === 503) return route.fulfill({ status: 503, json: { error: { code: "storage_unavailable" } } });
      }
      if (input.locator === "https://new-source.invalid/rss" && firstStatus === 201) await addGate;
      const target = sources.find((source) => source.locator === input.locator);
      const saved = { ...(target ?? { ...personalSource, id: "82f800cb-bdfa-4a74-a4fa-000000000010" }), ...input };
      if (target) Object.assign(target, saved);
      else sources.push(saved);
      return route.fulfill({ status: 201, json: saved });
    });
    try {
      await page.goto(magicLink());
      await expect(page.getByTestId("rail-account-btn")).toBeAttached();
      await railClick(page, "rail-nav-sources");
      await expect(page.getByText(/Đang bật 9\/10 nguồn/)).toBeVisible();
      const first = page.getByRole("switch", { name: "Bật theo dõi Nguồn riêng 5" });
      const second = page.getByRole("switch", { name: "Bật theo dõi Nguồn riêng 6" });
      await first.click();
      await expect.poll(() => writes.length).toBe(1);
      await second.click();
      await expect(page.getByTestId("toast-host")).toContainText("tối đa 10 nguồn");
      await page.getByTestId("custom-source-url-input").fill("https://new-source.invalid/rss");
      await page.getByTestId("add-source-submit-btn").click();
      await expect.poll(() => writes.map(({ enabled }) => enabled)).toEqual([true, false]);
      const added = page.getByRole("switch", { name: "Bật theo dõi new-source.invalid" });
      if (firstStatus === 503) await expect(added).toBeEnabled();
      release();
      if (firstStatus === 503) {
        await expect(first).toBeEnabled();
        await second.click();
      }
      await expect(page.getByText(/Đang bật 10\/10 nguồn/)).toBeVisible();
      releaseAdd();
      await expect(added).toBeEnabled();
      await page.reload();
      await expect(page.getByTestId("rail-account-btn")).toBeAttached();
      await railClick(page, "rail-nav-sources");
      await expect(page.getByText(/Đang bật 10\/10 nguồn/)).toBeVisible();
    } finally {
      release();
      releaseAdd();
    }
  });
}

test("an over-limit account can verify after reload and turn off extra sources", async ({ page, baseURL }) => {
  const sources = followedSources(6);
  await mockAuth(page, baseURL!);
  await mockAccount(page);
  await page.route("**/api/me/sources", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: sources });
    const input = route.request().postDataJSON();
    const source = sources.find(({ locator }) => locator === input.locator)!;
    source.enabled = input.enabled;
    return route.fulfill({ json: source, status: 201 });
  });
  await page.route("**/api/briefs/stream", (route) => {
    expect(route.request().postDataJSON().article_ids).toEqual(["a_disc_1"]);
    return route.fulfill({ contentType: "text/event-stream", body: sseForResult(result) });
  });
  await page.goto(magicLink());
  await expect(page.getByTestId("rail-account-btn")).toBeAttached();
  await page.reload();
  await expect(page.getByTestId("rail-account-btn")).toBeAttached();
  await railClick(page, "rail-nav-sources");
  await expect(page.getByText(/Đang bật 11\/10 nguồn/)).toBeVisible();
  await railClick(page, "rail-nav-discover");
  const stream = page.waitForResponse("**/api/briefs/stream");
  await verifyFirstDiscoverCard(page);
  expect((await stream).ok()).toBe(true);
  await railClick(page, "rail-nav-sources");
  await page.getByRole("switch", { name: "Tắt theo dõi Nguồn riêng 6" }).click();
  await expect(page.getByText(/Đang bật 10\/10 nguồn/)).toBeVisible();
});

test("signing out discards Dev credentials and account drafts", async ({ page, baseURL }) => {
  await mockAuth(page, baseURL!, undefined, true);
  await mockAccount(page);
  await page.route("**/api/briefs/stream", (route) => {
    expect(route.request().headers()["x-llm-api-key"]).toBeUndefined();
    expect(route.request().headers().authorization).toBeUndefined();
    return route.fulfill({ contentType: "text/event-stream", body: sseForResult(result) });
  });
  await page.goto(magicLink());
  await expect(page.getByTestId("rail-account-btn")).toBeAttached();
  await openByok(page);
  await page.getByTestId("byok-api-key-input").fill("fake-byok-account-fixture");
  await page.getByTestId("byok-save-btn").click();
  await page.getByTestId("dev-exit-btn").click();
  await railClick(page, "rail-nav-profile");
  await expect(page.getByTestId(`profile-card-${personalProfile.id}`)).toBeVisible();
  const draft = page.getByTestId("profile-card-ai-rag")
    .getByRole("textbox", { name: /Thêm chủ đề quan tâm/ });
  await draft.fill("Bản nháp riêng");
  await railClick(page, "rail-account-btn");
  await page.getByTestId("auth-signout-btn").click();
  await railClick(page, "rail-nav-profile");
  await expect(draft).toHaveValue("");
  await openByok(page);
  await expect(page.getByTestId("byok-api-key-input")).toHaveValue("");
  await page.getByTestId("byok-close-btn").click();
  const stream = page.waitForResponse("**/api/briefs/stream");
  await page.getByTestId("dev-quick-run-btn").click();
  expect((await stream).ok()).toBe(true);
});

test("a pending history restore cannot replace a newer brief after a workspace switch", async ({ page, baseURL }) => {
  await mockAuth(page, baseURL!, undefined, true);
  await mockAccount(page);
  const historyPath = `**/api/me/runs/${savedRun.run_id}`;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(historyPath, async (route) => {
    await pending;
    await route.fulfill({ json: { ...result, workspace: "user" } }).catch(() => {});
  });
  const next = { ...makeResult(), run_id: "run_newer_fixture" };
  next.items[0].title = "Bản tin mới hơn";
  await page.route("**/api/briefs/stream", (route) =>
    route.fulfill({ contentType: "text/event-stream", body: sseForResult(next) }));
  try {
    await page.goto(magicLink());
    await railClick(page, "rail-nav-profile");
    await page.getByRole("tab", { name: /Lịch sử phiên/ }).click();
    const detail = page.waitForRequest(historyPath);
    await page.getByTestId(`server-history-restore-${savedRun.run_id}`).click();
    const request = await detail;
    const finished = request.response().then((response) => response?.finished());
    await railClick(page, "dev-studio-btn");
    await page.getByTestId("dev-exit-btn").click();
    await railClick(page, "rail-nav-discover");
    await verifyFirstDiscoverCard(page);
    await expect(page.getByText("Bản tin mới hơn", { exact: true })).toBeVisible();
    release();
    await finished;
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect(page.getByText("Bản tin mới hơn", { exact: true })).toBeVisible();
  } finally {
    release();
  }
});

test("closing personalization drawer resets unsaved draft when switching profiles", async ({ page }) => {
  await mockHealth(page);
  await page.goto("/");
  await page.getByTestId("personalize-btn").click();
  const draft = page.getByTestId("personalize-interest-input");
  await draft.fill("Chủ đề của hồ sơ trước");
  await page.getByTestId("personalize-close-btn").click();
  await expect(page.getByTestId("personalize-drawer")).toHaveCount(0);
  await railClick(page, "rail-nav-profile");
  await page.getByTestId("profile-card-infra-sec").getByRole("button", { name: "Chọn hồ sơ này" }).click();
  await railClick(page, "rail-nav-discover");
  await page.getByTestId("personalize-btn").click();
  await expect(page.getByTestId("personalize-interest-input")).toHaveValue("");
});

async function mockAccount(page: Page) {
  let profile = personalProfile;
  let source: PersonalSource | null = personalSource;
  await page.route("**/api/me/**", async (route) => {
    const request = route.request();
    expect(request.headers().authorization).toBe(authorization);
    const url = new URL(request.url());
    const method = request.method();
    switch (`${method} ${url.pathname}`) {
      case "GET /api/me/profile":
        return route.fulfill({ json: [profile] });
      case "PUT /api/me/profile":
        expect(request.postDataJSON()).toMatchObject({
          id: profile.id, interests: ["học máy", "RAG"],
          description: personalProfile.description, filters: personalProfile.filters,
        });
        profile = { ...profile, interests: ["học máy", "RAG"] };
        return route.fulfill({ json: profile });
      case "GET /api/me/sources":
        return route.fulfill({ json: source ? [source] : [] });
      case "POST /api/me/sources":
        expect(request.postDataJSON()).toMatchObject({
          locator: personalSource.locator, enabled: false, retention_hours: 48,
        });
        source = { ...personalSource, enabled: false };
        return route.fulfill({ status: 201, json: source });
      case `DELETE /api/me/sources/${personalSource.id}`:
        source = null;
        return route.fulfill({ status: 204 });
      case "GET /api/me/runs":
        expect(url.searchParams.get("limit")).toBe("20");
        return route.fulfill({ json: url.searchParams.has("cursor")
          ? { items: [{ ...savedRun, run_id: "run_older_fixture" }], next_cursor: null }
          : { items: [savedRun], next_cursor: "next-page-fixture" } });
      case `GET /api/me/runs/${savedRun.run_id}`:
        return route.fulfill({ json: { ...result, workspace: "user" } });
      default:
        throw new Error(`Unexpected account endpoint: ${method} ${url.pathname}`);
    }
  });
}

async function expectSessionPrivacy(page: Page, consoleMessages: string[]) {
  const stores = await page.evaluate(() => ({
    local: Object.entries(localStorage),
    session: Object.entries(sessionStorage),
  }));
  expect(JSON.stringify(stores.local.find(([key]) => key === sessionKey))).toContain(accessToken);
  for (const token of [accessToken, refreshToken]) {
    expect(JSON.stringify(stores.local.filter(([key]) => key !== sessionKey))).not.toContain(token);
    expect(JSON.stringify(stores.session)).not.toContain(token);
    expect(JSON.stringify(await page.context().cookies())).not.toContain(token);
    expect(page.url()).not.toContain(token);
    expect(consoleMessages.join("\n")).not.toContain(token);
  }
}

test("source changes wait for the server ID and only confirm a successful deletion", async ({ page, baseURL }) => {
  await mockAuth(page, baseURL!);
  await mockAccount(page);
  let releasePost: () => void = () => {};
  let failDelete = true;
  let source: PersonalSource | null = null;
  const writes: boolean[] = [];
  const feed = "https://persist.invalid/feed";
  await page.route("**/api/me/sources**", async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: source ? [source] : [] });
    if (request.method() === "POST") {
      const input = request.postDataJSON();
      writes.push(input.enabled);
      if (writes.length <= 2) await new Promise<void>((resolve) => { releasePost = resolve; });
      source = { ...personalSource, name: "persist.invalid", locator: feed, enabled: input.enabled };
      return route.fulfill({ json: source, status: 201 });
    }
    expect(request.url()).toContain(personalSource.id);
    if (failDelete) return route.fulfill({ status: 503, json: { error: { code: "storage_unavailable" } } });
    source = null;
    return route.fulfill({ status: 204 });
  });
  await page.goto(magicLink());
  await railClick(page, "rail-nav-sources");
  await expect(page.getByTestId("sources-sync-badge")).toContainText("Đồng bộ tài khoản");
  const row = page.getByTestId("sources-grid").getByRole("article").filter({ hasText: "persist.invalid" });
  const toggle = row.getByRole("switch");
  const remove = row.getByRole("button", { name: /Xóa nguồn/ });
  await page.getByTestId("custom-source-url-input").fill(feed);
  await page.getByTestId("add-source-submit-btn").click();
  await expect.poll(() => writes.length).toBe(1);
  await expect(remove).toBeDisabled();
  await expect(toggle).toBeDisabled();
  releasePost();
  await toggle.click();
  await expect.poll(() => writes.length).toBe(2);
  await expect(toggle).toBeDisabled();
  releasePost();
  await toggle.click();
  await expect.poll(() => writes).toEqual([true, false, true]);
  await expect(toggle).toHaveAttribute("aria-checked", "true");

  await remove.click();
  await expect(page.getByTestId("sources-sync-error")).toBeVisible();
  await expect(row).toBeVisible();
  await expect(page.getByTestId("toast-host")).not.toContainText("Đã xóa nguồn");
  failDelete = false;
  await remove.click();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId("toast-host")).toContainText("Đã xóa nguồn");
  await page.reload();
  await railClick(page, "rail-nav-sources");
  await expect(page.getByTestId("sources-sync-badge")).toContainText("Đồng bộ tài khoản");
  await expect(row).toHaveCount(0);
});

const metrics: AdlcMetricPoint = {
  version: "prompt-wave2",
  runs: 4,
  supported: 6,
  contradicted: 2,
  supported_ratio: 0.75,
  contradicted_ratio: 0.25,
  avg_latency_ms: 210,
  p95_latency_ms: 360,
  feedback_ratios: { correct: 0.5, incorrect: 0.25, unsure: 0.25 },
};

test("magic link resend uses the same address and focuses invalid input", async ({ page, baseURL }) => {
  await mockAuth(page, baseURL!);
  await gotoWorkbench(page, "light");
  await railClick(page, "rail-auth-btn");
  const input = page.getByTestId("auth-email-input");
  const submit = page.getByTestId("auth-submit-btn");
  await input.fill(email);
  await submit.click();
  await expect(page.getByTestId("auth-sent-notice")).toBeVisible();
  const resend = page.waitForResponse((response) => response.url().includes("/auth/v1/otp?") &&
    response.request().method() === "POST");
  await submit.click();
  expect((await resend).ok()).toBe(true);
  await expect(input).toHaveAttribute("spellcheck", "false");
  await input.fill("sai");
  await submit.click();
  await expect(page.getByTestId("auth-error")).toBeVisible();
  await expect(input).toBeFocused();
});

for (const theme of ["light", "dark"] as const) {
  test(`ADLC shows ten readable versions at mobile width in ${theme} mode`, async ({ page }) => {
    await mockHealth(page, true);
    const versions = Array.from({ length: 10 }, (_, index) => `prompt-wave2-version-${index}`);
    await page.route("**/api/dev/metrics/adlc?*", (route) => route.fulfill({
      json: { series: versions.map((version) => ({ ...metrics, version })) },
    }));
    await gotoWorkbench(page, theme);
    await railClick(page, "dev-studio-btn");
    await page.getByTestId("dev-tab-adlc").click();
    const charts = page.getByTestId("dev-adlc-server-metrics").getByRole("img");
    await expect(charts).toHaveCount(2);
    const groupsFit = await charts.first().evaluate((svg) => {
      const bars = [...svg.querySelectorAll<SVGRectElement>('rect[fill="#34D399"], rect[fill="#FB7185"]')];
      return bars.length === 20 && bars.slice(1).every((bar, index) => {
        const previous = bars[index].getBBox();
        return previous.x + previous.width < bar.getBBox().x;
      });
    });
    expect(groupsFit).toBe(true);
    for (const chart of await charts.all()) {
      for (const version of versions) await expect(chart.getByText(version, { exact: true })).toHaveCount(1);
      if (page.viewportSize()?.width === 390) {
        expect(await chart.evaluate((svg) => svg.parentElement!.scrollWidth > svg.parentElement!.clientWidth)).toBe(true);
      }
    }
    await expectNoHorizontalOverflow(page);
  });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(theme, () => {
    test("magic link syncs profile, sources and history with an in-memory request token", async ({ page, baseURL }) => {
      if (!baseURL) throw new Error("Expected the mock preview URL");
      const consoleMessages: string[] = [];
      page.on("console", (message) => consoleMessages.push(message.text()));
      await mockAuth(page, baseURL);
      await mockAccount(page);
      await page.route("**/api/briefs/stream", (route) => {
        expect(route.request().headers().authorization).toBe(authorization);
        expect(route.request().postData()).not.toContain(accessToken);
        expect(route.request().postDataJSON().profile).toMatchObject({
          description: personalProfile.description, filters: personalProfile.filters,
        });
        return route.fulfill({ contentType: "text/event-stream", body: sseForResult(result) });
      });

      await gotoWorkbench(page, theme);
      await railClick(page, "rail-auth-btn");
      await page.getByTestId("auth-email-input").fill(email);
      await page.getByTestId("auth-submit-btn").click();
      await expect(page.getByTestId("auth-sent-notice")).toBeVisible();
      await expectNoHorizontalOverflow(page);
      const fragment = new URLSearchParams({
        access_token: accessToken, refresh_token: refreshToken,
        expires_in: "3600", token_type: "bearer", type: "magiclink",
      });
      await page.goto(`/?callback=1#${fragment}`);
      await expect.poll(() => new URL(page.url()).hash).toBe("");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

      await railClick(page, "rail-nav-profile");
      const profile = page.getByTestId(`profile-card-${personalProfile.id}`);
      await expect(profile).toContainText(personalProfile.name);
      const interest = profile.getByRole("textbox", { name: /Thêm chủ đề quan tâm/ });
      await expect(profile).toContainText("Đang kích hoạt");
      await railClick(page, "rail-nav-discover");
      const beforeEdit = page.waitForResponse("**/api/briefs/stream");
      await verifyFirstDiscoverCard(page);
      expect((await beforeEdit).ok()).toBe(true);
      await railClick(page, "rail-nav-profile");
      await interest.fill("RAG");
      const saved = page.waitForResponse((response) =>
        response.url().endsWith("/api/me/profile") && response.request().method() === "PUT");
      await interest.press("Enter");
      expect((await saved).ok()).toBe(true);
      await page.getByRole("tab", { name: /Lịch sử phiên/ }).click();
      const pagination = page.waitForResponse((response) => new URL(response.url()).searchParams.has("cursor"));
      await page.getByTestId("server-history-load-more").click();
      expect(new URL((await pagination).url()).searchParams.get("cursor")).toBe("next-page-fixture");
      await expect(page.getByTestId("server-history-item-run_older_fixture")).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await page.getByTestId(`server-history-restore-${savedRun.run_id}`).click();
      await expect(page.getByTestId("claim-cl_supported")).toBeVisible();

      await railClick(page, "rail-nav-sources");
      const sourceId = `me-${personalSource.id}`;
      const source = page.getByTestId(`source-preset-${sourceId}`);
      await expect(source).toContainText(personalSource.name);
      await expectNoHorizontalOverflow(page);
      const toggle = page.getByTestId(`toggle-source-${sourceId}`);
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await page.getByTestId(`remove-source-${sourceId}`).click();
      await expect(source).toHaveCount(0);

      await railClick(page, "rail-nav-discover");
      const stream = page.waitForResponse("**/api/briefs/stream");
      await verifyFirstDiscoverCard(page);
      expect((await stream).ok()).toBe(true);
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      await expectSessionPrivacy(page, consoleMessages);

      await railClick(page, "rail-account-btn");
      await expect(page.getByTestId("auth-user-email")).toHaveText(email);
      await page.getByTestId("auth-signout-btn").click();
      await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), sessionKey)).toBeNull();
      await expect(page.getByTestId("claim-cl_supported")).toHaveCount(0);
      await railClick(page, "rail-nav-profile");
      await expect(profile).toHaveCount(0);
      await page.getByRole("tab", { name: /Lịch sử phiên/ }).click();
      await expect(page.getByTestId("session-history-empty")).toBeVisible();
      expect(consoleMessages.join("\n")).not.toContain(accessToken);
    });

    test("renders stored ADLC metrics and bilingual clusters", async ({ page }) => {
      await mockHealth(page, true);
      const groups: string[] = [];
      await page.route("**/api/dev/metrics/adlc?*", (route) => {
        const { searchParams } = new URL(route.request().url());
        const group = searchParams.get("group_by") ?? "";
        groups.push(group);
        const days = (Date.parse(searchParams.get("to")!) - Date.parse(searchParams.get("from")!)) / 86_400_000;
        expect([7, 30]).toContain(days);
        return route.fulfill({ json: { series: group === "prompt_version" ? []
          : [metrics, { ...metrics, version: "pipeline-wave2", avg_latency_ms: 450 }] } });
      });
      const digest = makeResult();
      const [bilingual, legacy] = digest.items;
      bilingual.matched_clusters = ["ml"];
      bilingual.matched_keywords = ["ml", "học máy", "machine learning"];
      bilingual.title = "Học máy và machine learning";
      await page.route("**/api/briefs/stream", (route) =>
        route.fulfill({ contentType: "text/event-stream", body: sseForResult(digest) }));

      await gotoWorkbench(page, theme);
      await verifyFirstDiscoverCard(page);
      const cluster = page.getByTestId(`matched-cluster-${bilingual.id}-0`);
      await expect(cluster).toHaveText("ml");
      await expect(page.getByTestId(`matched-clusters-${legacy.id}`)).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      await railClick(page, "dev-studio-btn");
      await page.getByTestId("dev-tab-adlc").click();
      await expect(page.getByTestId("dev-adlc-empty")).toBeVisible();
      await page.getByTestId("adlc-group-by-select").selectOption("pipeline_version");
      const server = page.getByTestId("dev-adlc-server-metrics");
      await expect(server).toContainText("Được hỗ trợ (supported): 6 (75%)");
      await expect(server).toContainText("Mâu thuẫn (contradicted): 2 (25%)");
      await expect(server).toContainText("Độ trễ P95: 360 ms");
      await expect(server.getByTestId("adlc-feedback-ratios")).toContainText("Chưa chắc (unsure): 25%");
      await server.getByTestId("adlc-server-version-pipeline-wave2").click();
      await expect(server).toContainText("Độ trễ TB: 450 ms");
      await expect(server.getByRole("img")).toHaveCount(2);
      const range = page.waitForResponse("**/api/dev/metrics/adlc?*");
      await page.getByTestId("adlc-window-select").selectOption("7");
      const query = new URL((await range).url()).searchParams;
      expect(Date.parse(query.get("to")!) - Date.parse(query.get("from")!)).toBe(7 * 86_400_000);
      expect(groups).toEqual(["prompt_version", "pipeline_version", "pipeline_version"]);
    });
  });
}
