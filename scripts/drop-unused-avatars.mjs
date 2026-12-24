// Delete the profile pictures no page of a rendered site shows.
//
// The archive holds a picture of everybody in the workspace, present and past,
// because it holds everybody's messages. The site shows the people in the
// channels it publishes. A picture nothing links to is still served to anyone
// who asks for its address, and its name is a user id: it says that somebody
// exists whom only a direct message knows about.
//
// By what the pages refer to rather than by who may be shown, because the
// pages are what decided that.
import fs from "fs";
import path from "path";

const [site] = process.argv.slice(2);

if (!site) {
  console.error("usage: drop-unused-avatars.mjs <rendered-site>");
  process.exit(2);
}

const html = path.join(site, "html");
const avatars = path.join(html, "avatars");
const shown = new Set();

for (const entry of fs.readdirSync(html, { recursive: true })) {
  const file = String(entry);

  if (!/\.(html|json)$/.test(file)) continue;

  const contents = fs.readFileSync(path.join(html, file), "utf8");

  for (const [, name] of contents.matchAll(/avatars\/([\w./-]+)/g)) {
    shown.add(path.normalize(name));
  }
}
for (const page of ["index.html", "search.html"]) {
  const contents = fs.readFileSync(path.join(site, page), "utf8");

  for (const [, name] of contents.matchAll(/avatars\/([\w./-]+)/g)) {
    shown.add(path.normalize(name));
  }
}

let dropped = 0;

if (fs.existsSync(avatars)) {
  for (const entry of fs.readdirSync(avatars, { recursive: true })) {
    const file = path.join(avatars, String(entry));

    if (!fs.statSync(file).isFile() || shown.has(String(entry))) continue;

    fs.rmSync(file);
    dropped++;
  }

  // Its directory names the person too.
  const history = path.join(avatars, "history");
  if (fs.existsSync(history)) {
    for (const person of fs.readdirSync(history)) {
      const dir = path.join(history, person);
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    }
  }
}

console.log(`  ${dropped} profile pictures no page shows, left out`);
