/** Placeholder hardware figures shown until the NAS API exists. */
const TB = 1e12;
export const POOL = {
  name: "Main pool", level: "RAID 5", total: 21.8 * TB, used: 11.2 * TB,
  usage: [["Movies", 6.1 * TB, "#7b5cf0"], ["Photos", 2.7 * TB, "#ee4c93"], ["Backups", 1.6 * TB, "#f2a51f"], ["Documents", 0.8 * TB, "#0a7aff"]] as [string, number, string][],
  disks: [["Bay 1", "8 TB", 34], ["Bay 2", "8 TB", 35], ["Bay 3", "8 TB", 37], ["Bay 4", "8 TB", 34]] as [string, string, number][],
};
export const DEVICE = { model: "yyfs NAS", cpu: "4-core, 2.0 GHz", memory: "16 GB", version: "0.1.0 (front-end preview)" };
export const NET = { ip: "192.168.1.20", mask: "255.255.255.0", gateway: "192.168.1.1", dns: "192.168.1.1", speed: "2.5 Gb/s" };
export const USERS = [["Admin", "Full access", "#0a7aff"], ["Family", "Photos, Movies, Documents", "#34a853"], ["Guest", "Movies, read only", "#7b7f87"]] as [string, string, string][];
