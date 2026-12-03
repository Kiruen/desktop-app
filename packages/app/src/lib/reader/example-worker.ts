import { getQuickJS } from "quickjs-emscripten";
self.onmessage = async (event: MessageEvent<string>) => {
  try {
    const engine = await getQuickJS();
    const vm = engine.newContext();
    try {
      vm.runtime.setMemoryLimit(12 * 1024 * 1024);
      vm.runtime.setMaxStackSize(256 * 1024);
      const end = Date.now() + 1500;
      vm.runtime.setInterruptHandler(() => Date.now() > end);
      const lines: string[] = [];
      let size = 0;
      const log = vm.newFunction("log", (...args) => {
        if (size < 16000) {
          const line = args.map((a) => vm.getString(a).slice(0, 2048)).join(" ");
          size += line.length + 1;
          lines.push(line);
        }
      });
      const consoleObject = vm.newObject();
      vm.setProp(consoleObject, "log", log);
      vm.setProp(vm.global, "console", consoleObject);
      log.dispose();
      consoleObject.dispose();
      const r = vm.evalCode(event.data);
      if (r.error) {
        const message = vm.dump(r.error);
        r.error.dispose();
        throw Error(message.message || String(message));
      }
      if (!lines.length) lines.push(vm.getString(r.value).slice(0, 4096));
      r.value.dispose();
      self.postMessage({ output: lines.join("\n") });
    } finally {
      vm.dispose();
    }
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
