import { createDesktopWorker, DocumentWorkCancelled } from "@/lib/worker/desktopWorker";

test("cancelled layout cannot finish an operation in the replacement desktop worker", async () => {
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  const stopFirst = vi.fn();
  const stopSecond = vi.fn();
  const launch = vi
    .fn()
    .mockReturnValueOnce({ api: { createGraph: () => first.promise }, terminate: stopFirst })
    .mockReturnValueOnce({ api: { createGraph: () => second.promise }, terminate: stopSecond });
  const busy = vi.fn();
  const worker = createDesktopWorker<{ createGraph: () => Promise<string> }>(launch, busy);

  const oldLayout = worker.api.createGraph();
  const cancelled = expect(oldLayout).rejects.toBeInstanceOf(DocumentWorkCancelled);
  expect(worker.cancel()).toBe(true);
  await cancelled;
  expect(stopFirst).toHaveBeenCalledOnce();

  const newLayout = worker.api.createGraph();
  first.resolve("old layout");
  await first.promise;
  expect(busy.mock.calls.map(([value]) => value)).toEqual([true, false, true]);

  second.resolve("new layout");
  await expect(newLayout).resolves.toBe("new layout");
  expect(busy).toHaveBeenLastCalledWith(false);
  expect(worker.cancel()).toBe(false);
  worker.dispose();
  expect(stopSecond).toHaveBeenCalledOnce();
});
