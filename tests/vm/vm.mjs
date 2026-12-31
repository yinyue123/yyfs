// The test NAS: hub and yyfsd in a small Linux VM, see init.
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";

/** A shell command on the NAS. */
export const nas = (cmd, input) => new Promise((ok, bad) => {
  const s = net.connect(9999, "127.0.0.1"); let out = "";
  s.setTimeout(60000, () => s.destroy(new Error("the NAS shell does not answer")));
  s.on("data", (d) => (out += d)); s.on("error", bad); s.on("close", () => { const i = out.lastIndexOf("\n__end"); if (i < 0) bad(new Error("no answer: " + out)); else ok(out.slice(0, i)); });
  s.write(`exec 2>&1; cd /data/files/anna 2>/dev/null; ${cmd}\nprintf '\\n__end'; exit\n`);
});

/** dir: build/vm. The hub is on localhost:18190. */
export function startVm(dir) {
  const vm = spawn("qemu-system-aarch64", ["-M", "virt", "-cpu", "max,pauth-impdef=on", "-accel", "tcg,thread=multi", "-smp", "2", "-m", "2048", "-display", "none", "-no-reboot", "-serial", "stdio",
  "-kernel", path.join(dir, "linux"), "-initrd", path.join(dir, "nas.gz"), "-append", "rdinit=/yyinit console=ttyAMA0 quiet panic=1", "-device", "virtio-net-pci,netdev=n,romfile=",
  "-netdev", "user,id=n," + ["tcp:127.0.0.1:18190-:18190", "tcp:127.0.0.1:13590-:13590", "udp:127.0.0.1:13590-:13590", "tcp:127.0.0.1:9999-:9999"].map((x) => "hostfwd=" + x).join()]);
  let vmlog = ""; for (const s of [vm.stdout, vm.stderr]) s.on("data", (d) => (vmlog += d)); vm.on("error", (e) => (vmlog += e));
  return { kill: (s) => vm.kill(s), log: () => vmlog };
}
