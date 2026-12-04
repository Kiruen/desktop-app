import { expect, it, vi } from "vitest";
import { debouncedSave, flushAllWrites } from "./persist";

const write = vi.hoisted(()=>vi.fn());
vi.mock("../services/platform",()=>({ getPlatformService:()=>({
  getAppDataDir:async()=>"/app",joinPath:async(...names:string[])=>names.join("/"),
  mkdir:async()=>{},writeTextFile:write,
}) }));

it("coalesces slow snapshots, writes them in order and waits for the last save",async()=>{
  vi.useFakeTimers();
  try {
    let finish!:()=>void;
    write.mockImplementationOnce(()=>new Promise<void>(r=>{finish=r})).mockResolvedValue(undefined);
    debouncedSave("storyteller",{version:1});
    await vi.advanceTimersByTimeAsync(501);
    debouncedSave("storyteller",{version:2});
    await vi.advanceTimersByTimeAsync(501);
    debouncedSave("storyteller",{version:3});
    const flush=flushAllWrites();
    expect(write).toHaveBeenCalledTimes(1);
    finish();
    await flush;
    expect(write.mock.calls.map(([,snapshot])=>JSON.parse(snapshot).version)).toEqual([1,3]);
  } finally {vi.useRealTimers();}
});
