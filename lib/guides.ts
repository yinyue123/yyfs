/** Buying and software guides shown in News. Bundled with the interface, so they work offline and before sign-in. */
export type Block = string | { h: string } | { ul: string[] } | { steps: string[] } | { tip: string } | { table: string[][] };
export type Guide = { id: string; kind: "hardware" | "software"; title: string; summary: string; icon: string; tint: [string, string]; body: Block[]; /** App Store entries it talks about. */ apps?: string[] };

export const GUIDES: Guide[] = [
  { id: "first-server", kind: "hardware", title: "Choosing your first home server", summary: "Three kinds of machine, and who each one suits", icon: "server", tint: ["#4b8dff", "#2546c9"], body: [
    "A home server is a computer that stays on, holds your files and runs a few apps. You don’t need a powerful one. What matters most is how many drives it holds, how much power it uses and how quiet it is.",
    { table: [["Kind", "Good for", "Watch out for"], ["Ready-made NAS case", "Two to eight drives in a small, tidy box", "Memory is sometimes soldered. Check that it can be expanded"], ["Mini PC", "Apps and films with very little power and noise", "Usually has room for one or two small drives only"], ["Desktop you build", "Many drives, easy repairs and upgrades", "Bigger, and often uses more power when idle"]] },
    { h: "What to decide first" }, { steps: ["Add up the files you have today, then double it for the next few years.", "Choose how many drives may fail before you lose anything. One is enough for most homes.", "List what it should do: only store files, or also play films, sort photos and run apps.", "Pick the smallest machine that covers all three."] },
    { tip: "Buy one more drive bay than you need today. Adding a drive later is far easier than moving to a new machine." } ] },
  { id: "drives", kind: "hardware", title: "Which hard drives to buy", summary: "CMR or SMR, how big, and how many", icon: "drive", tint: ["#8b93a7", "#3d4558"], body: [
    "Drives hold everything you care about, so spend your time here first.",
    { h: "Choose CMR drives" }, "Hard drives write in one of two ways. CMR drives write tracks side by side. SMR drives overlap them to save cost, which makes long writes very slow. Rebuilding a group of drives is one long write, so SMR drives are a poor fit for a server.",
    "Drives sold for NAS use, such as WD Red Plus, Seagate IronWolf and Toshiba N300, are CMR. Plain WD Red drives in some sizes are SMR. The maker’s data sheet always says which it is.",
    { h: "Size and number" }, { ul: ["Larger drives cost less per terabyte and use less power in total.", "Fewer drives means less noise and fewer parts to fail.", "Use drives of the same size. Space beyond the smallest one is usually wasted."] },
    { h: "SSDs" }, "Put the system and apps on a small SSD. It makes everything feel quick, and lets the hard drives rest. Films and photos don’t need one.",
    { tip: "Test a new drive before trusting it. If a drive is going to fail early, it often does so in the first weeks." } ] },
  { id: "raid", kind: "hardware", title: "RAID in plain words", summary: "What each level protects, and what it doesn’t", icon: "shield", tint: ["#35c08e", "#0c6e55"], body: [
    "RAID joins several drives into one space. Most levels keep extra information so that the files survive when a drive breaks.",
    { table: [["Level", "Drives", "Space you get", "Can fail"], ["RAID 0", "2 or more", "All of it", "None"], ["RAID 1", "2", "One drive", "1"], ["RAID 5", "3 or more", "All but one drive", "1"], ["RAID 6", "4 or more", "All but two drives", "2"], ["RAID 10", "4 or more, even", "Half", "1, sometimes more"]] },
    "For two drives choose RAID 1. For three or four, RAID 5 is a good balance. With five or more large drives, RAID 6 is safer, because a rebuild can take more than a day and a second drive may fail during it.",
    { h: "RAID is not a backup" }, "RAID only helps with a broken drive. It won’t help if you delete a file, if ransomware changes your files, or after a fire or theft. Keep a real backup as well.",
    { tip: "A simple rule is 3-2-1: three copies, on two kinds of storage, with one of them somewhere else." } ] },
  { id: "cpu-memory", kind: "hardware", title: "Processor and memory", summary: "How much you need for what you plan to do", icon: "cpu", tint: ["#9a7bff", "#4c2fb3"], body: [
    "Storing files needs very little. Apps are what use the processor and memory.",
    { table: [["You want to", "Processor", "Memory"], ["Store and share files", "Any 2-core from the last ten years", "4 GB"], ["Play films on devices that support them", "Any 2-core", "4 GB"], ["Convert films while playing", "Intel with Quick Sync video", "8 GB"], ["Sort photos and recognise faces", "4 cores", "8 GB"], ["Run ten or more apps", "4 cores or more", "16 GB"], ["Run virtual machines", "6 cores or more", "32 GB"]] },
    { h: "Converting films" }, "If a phone or TV can’t play a film’s format, the server converts it on the fly. This is heavy work for a processor but light work for the video unit built into most Intel chips. A small chip such as the Intel N100 handles it well.",
    { h: "ECC memory" }, "ECC memory finds and corrects small errors. It is good to have, but not required at home. Regular backups matter more.",
    { tip: "Memory is the easiest upgrade later. Check that the machine has a free slot." } ] },
  { id: "network", kind: "hardware", title: "Getting full speed from your network", summary: "Cables, switches and when 2.5 Gb/s is worth it", icon: "network", tint: ["#35b8e8", "#0c5f9e"], body: [
    "Connect the server to your router with a cable. Wi-Fi is fine for your phone and laptop, but the server itself should be wired.",
    { table: [["Link", "Real speed", "Copying a 50 GB folder"], ["1 Gb/s", "About 110 MB/s", "About 8 minutes"], ["2.5 Gb/s", "About 280 MB/s", "About 3 minutes"], ["10 Gb/s", "Up to 1,100 MB/s", "Limited by the drives"]] },
    "1 Gb/s is plenty for films. Even a very high quality 4K film needs around 100 Mb/s, a tenth of the link. Choose 2.5 Gb/s if you often copy large videos or edit photos straight from the server.",
    { ul: ["Every part on the way must support the faster speed: server, switch and computer.", "Cat 5e cable is enough for 2.5 Gb/s in a normal home.", "A single hard drive reads at about 150 to 280 MB/s, so 10 Gb/s needs several drives or SSDs."] } ] },
  { id: "power", kind: "hardware", title: "Power, noise and a safe shutdown", summary: "What it costs to leave it on, and why a UPS helps", icon: "plug", tint: ["#ffb340", "#d0601a"], body: [
    "A server runs all day, so idle power matters more than the maximum. Multiply the watts by 8.76 to get the kilowatt hours for a year, then by your electricity price.",
    { table: [["Machine", "Rough idle power", "A year"], ["Mini PC with an SSD", "10 W", "88 kWh"], ["Small NAS with two drives", "20 W", "175 kWh"], ["Four-drive NAS", "35 W", "307 kWh"], ["Old gaming desktop", "80 W", "701 kWh"]] },
    { h: "Noise" }, "Hard drives make most of the sound. Keep the server out of the bedroom, stand it on something soft, and prefer one large slow fan over small fast ones.",
    { h: "Use a UPS" }, "A UPS is a battery between the wall and the server. If the power goes out it gives the server a few minutes to finish writing and switch off properly. Choose one with a USB port so the server knows when to do that." ] },
  { id: "old-computer", kind: "hardware", title: "Start with a computer you already have", summary: "A free way to try a home server", icon: "recycle", tint: ["#6fcf6a", "#25803c"], body: [
    "An old laptop or office desktop is a good way to learn before you spend anything.",
    { ul: ["Any 64-bit computer with 4 GB of memory is enough to begin.", "Replace the system drive with an SSD if it still has a hard drive.", "A laptop has a built-in battery, which works like a small UPS. Take the battery out if it is swollen.", "Avoid USB drives for storage that must stay reliable. The connection can drop."] },
    { steps: ["Copy anything you need off the computer. Setting it up erases the drives.", "Clean out the dust and check that the fan turns.", "Connect it to your router with a cable.", "Use it for a month with files you also have elsewhere.", "Then decide what the next machine needs."] } ] },
  { id: "films", kind: "software", title: "Your own film library", summary: "Watch your collection on the TV, phone and laptop", icon: "tv", tint: ["#9b6bff", "#2c6bd8"], apps: ["jellyfin"], body: [
    "Jellyfin turns a folder of films and series into a library with posters, descriptions and a place to continue watching. It is free, and has apps for phones and many TVs.",
    { steps: ["Put your films in the Movies folder, one folder for each film.", "Install Jellyfin and open it.", "Create your account, then add /media as a library.", "Install the Jellyfin app on your TV or phone and enter your server’s address."] },
    { tip: "Name folders like “Film Name (2020)”. Jellyfin then finds the right poster almost every time." } ] },
  { id: "photos", kind: "software", title: "Keep your photos at home", summary: "Search and browse years of pictures", icon: "aperture", tint: ["#ff7eb0", "#b83280"], apps: ["photoprism", "syncthing"], body: [
    "PhotoPrism sorts your pictures by date, place and what is in them. Everything runs on your server, so your photos aren’t sent away to be recognised.",
    { ul: ["It needs at least 3 GB of free memory.", "The first scan of a large collection can take a day or more.", "It works best when it can read the original files."] },
    "To bring pictures from your phone, use Syncthing or another app that copies a folder to the server.",
    { tip: "Keep the pictures on your phone until you have checked that they arrived and that your backup has them too." } ] },
  { id: "own-cloud", kind: "software", title: "Replace your cloud drive", summary: "Files, calendar and contacts on your own server", icon: "cloud", tint: ["#35a7ff", "#0a5fb4"], apps: ["nextcloud", "syncthing"], body: [
    { table: [["", "Nextcloud", "Syncthing"], ["Best for", "Sharing with family, calendars, contacts", "Keeping folders the same on your own devices"], ["Works in a browser", "Yes", "Settings only"], ["Send someone a link", "Yes", "No"], ["Upkeep", "Some", "Very little"]] },
    "Choose Nextcloud if you want something that feels like a cloud service. Choose Syncthing if you only want the same folder on your laptop, desktop and server.",
    { tip: "Syncing is not a backup. A file deleted on one device is deleted on the others as well." } ] },
  { id: "smart-home", kind: "software", title: "A smart home that stays private", summary: "Lights, sensors and heating in one place", icon: "house", tint: ["#45c3f5", "#1583c7"], apps: ["home-assistant"], body: [
    "Home Assistant connects devices from many makers, so you don’t need a separate app for each brand. Rules run on your server, and keep working when the internet is down if the device itself can work locally.",
    { ul: ["Look for devices that work locally, using Zigbee, Matter or Wi-Fi with a local mode.", "Zigbee devices need a small USB adapter in the server.", "This version runs as a container. It has the full interface but not the add-on store."] },
    { tip: "Start with one room and one rule, such as a light that turns on at sunset." } ] },
  { id: "music", kind: "software", title: "Music, audiobooks and podcasts", summary: "Your own collection, streamed anywhere at home", icon: "music", tint: ["#ff6f91", "#c2294f"], apps: ["navidrome", "audiobookshelf"], body: [
    "Navidrome plays your music in the browser and in the many phone apps that support Subsonic. Audiobookshelf does the same for audiobooks and podcasts, and remembers where you stopped on every device.",
    { steps: ["Put your music in folders by artist, then album.", "Install Navidrome and create the first account.", "On your phone, install any Subsonic app and enter your server’s address."] },
    { tip: "Navidrome reads the tags inside the files, not the file names. Fix the tags first if albums look mixed up." } ] },
  { id: "paperwork", kind: "software", title: "Notes, PDFs and reading", summary: "Small tools you will use every week", icon: "file", tint: ["#ff8a8a", "#c4283c"], apps: ["memos", "stirling-pdf", "freshrss", "excalidraw"], body: [
    { ul: ["Memos: write quick notes from any device.", "Stirling PDF: merge, split, sign and convert PDFs without sending them to a website.", "FreshRSS: follow news sites and blogs in one list, with no ads or ranking.", "Excalidraw: sketch a diagram or plan."] },
    "All four can be removed again without affecting anything else, so they are a good way to learn how the App Store works." ] },
  { id: "developer", kind: "software", title: "Tools for people who code", summary: "Git hosting, a database and handy converters", icon: "code", tint: ["#7bd06a", "#2b7a3a"], apps: ["gitea", "postgres", "it-tools", "grafana"], body: [
    { ul: ["Gitea: host your repositories, with issues and pull requests.", "PostgreSQL: a dependable database for your own projects.", "IT Tools: converters and generators on one page.", "Grafana: charts from many kinds of data."] },
    { tip: "Back up Gitea’s storage. Code that only lives on one server has only one copy." } ] },
  { id: "docker", kind: "software", title: "What Docker is, without the jargon", summary: "Why apps on your server come in containers", icon: "box", tint: ["#3fb6e8", "#0d5a9c"], body: [
    "A container is an app packed together with everything it needs. It runs separately from the rest of the system, so you can add and remove apps without leaving bits behind.",
    { ul: ["Image: the package you download.", "Container: the app while it is installed and running.", "Volume: where the app keeps its data. It stays when the app is updated.", "Port: the number after the address that leads to the app, such as 8096."] },
    { tip: "Only install images from makers you trust. An app that can read your folders can also change them, unless they are set to read only." } ] },
  { id: "safe", kind: "software", title: "Keep your server safe", summary: "Five habits that prevent most trouble", icon: "lock", tint: ["#5b6b8c", "#1f2a44"], apps: ["uptime-kuma"], body: [
    { steps: ["Use a long, unique password, and a password manager to remember it.", "Don’t open ports on your router to the internet. Use a VPN such as WireGuard to reach home from outside.", "Install updates at least once a month.", "Keep a backup somewhere else, and try restoring a file from it twice a year.", "Give family members their own accounts with only the folders they need."] },
    "Uptime Kuma can send you a message when an app stops answering, so you hear about it before your family does." ] },
];

/* ---------- hardware finder ---------- */
export const USES = [["files", "Store and share files"], ["films", "Watch films at home"], ["convert", "Watch films away from home"], ["photos", "Sort photos by face and place"], ["apps", "Run many apps"], ["vm", "Run virtual machines"]] as const;
export type Use = (typeof USES)[number][0];
const NEED: Record<Use, [cpu: number, gb: number, net: number]> = { files: [0, 4, 0], films: [0, 4, 0], convert: [1, 8, 0], photos: [2, 8, 1], apps: [2, 16, 0], vm: [3, 32, 1] };
export function recommend(uses: Use[], tb: number, fail: 1 | 2) {
  const n = uses.map((u) => NEED[u]), top = (i: number, min: number) => Math.max(min, ...n.map((x) => x[i])), want = tb * 1.25;
  const sets = [4, 8, 12, 16, 20, 24].map((size) => { const min = fail === 1 ? 2 : 4, count = Math.max(min, Math.ceil(want / size) + fail); return { size, count, usable: (count - fail) * size, level: fail === 2 ? "RAID 6" : count === 2 ? "RAID 1" : "RAID 5" }; }).filter((x) => x.count <= 8).sort((a, b) => a.count - b.count || a.size - b.size);
  const convert = uses.includes("convert"), cpu = top(0, 0);
  return {
    cpu: ["Any 2-core processor", "Intel N100 class", "4 cores or more", "6 cores or more"][cpu] + (convert && cpu > 1 ? ", Intel with Quick Sync" : ""),
    cpuWhy: convert ? "Its video unit converts films while they play" : cpu > 1 ? "Several things can run at once" : "Storing and playing files is light work",
    memory: top(1, 4), network: top(2, 0) ? "2.5 Gb/s" : "1 Gb/s", networkWhy: top(2, 0) ? "Quicker for large copies" : "Plenty for films and everyday files",
    drives: sets[0], other: sets.find((s) => s.count > sets[0].count),
  };
}
