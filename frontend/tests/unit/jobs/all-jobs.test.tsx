// useAllJobs (the jobs and summaries the summary form and a job's summaries read): two reads that overlap leave the
// answer of the newest one. Nothing in the app calls its reload, so the hook is driven by its own API.
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { useAllJobs } from "../../../src/pages/jobs/shared";
import { makeJob } from "../../mocks/fixtures/dashboard";
import { jobsList } from "../../mocks/fixtures/jobs";
import { server } from "../../mocks/server";

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 60)));
const listOf = (slug: string) => ({ ...jobsList(), jobs: [makeJob({ slug, name: slug })] });

/** The first GET /api/jobs waits for `release` and then answers `older`; the later ones answer `newer` at once. */
function slowFirst(older: () => Response, newer: () => Response) {
  let asked = 0;
  let landed = false;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  server.use(
    http.get("/api/jobs", async () => {
      asked += 1;
      if (asked > 1) return newer();
      await gate;
      landed = true;
      return older();
    }),
  );
  return { asked: () => asked, release, landed: () => landed };
}

describe("useAllJobs: two reads that overlap", () => {
  it("keeps the jobs of the newest read when an older, slower one lands after it", async () => {
    const read = slowFirst(() => HttpResponse.json(listOf("test:old")), () => HttpResponse.json(listOf("test:new")));
    const { result } = renderHook(() => useAllJobs());
    await waitFor(() => expect(read.asked()).toBe(1));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.all?.map((j) => j.slug)).toEqual(["test:new"]));
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    expect(result.current.all?.map((j) => j.slug)).toEqual(["test:new"]);
    expect(result.current.error).toBeNull();
  });

  it("does not show the error of an older read after the newer one answered", async () => {
    const read = slowFirst(() => HttpResponse.json({ detail: "down" }, { status: 500 }), () => HttpResponse.json(listOf("test:new")));
    const { result } = renderHook(() => useAllJobs());
    await waitFor(() => expect(read.asked()).toBe(1));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.all?.map((j) => j.slug)).toEqual(["test:new"]));
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    expect(result.current.error).toBeNull();
    expect(result.current.all?.map((j) => j.slug)).toEqual(["test:new"]);
  });
});
