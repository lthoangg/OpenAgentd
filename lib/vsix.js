"use strict";

/**
 * Packs a light + dark theme pair into a small installable .vsix. Saving palettes this way gives
 * people a normal theme extension: no patching, it survives updates, and the file can be shared.
 */

const { themeFromPalette } = require("./theme-factory");

const PUBLISHER = "my-gradient-themes";

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Minimal ZIP writer (stored, no compression). `files` maps paths to strings. */
function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, "utf8");
    const data = Buffer.from(content, "utf8");
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0); // version needed
    fields.writeUInt16LE(0x0800, 2); // UTF-8 names
    fields.writeUInt16LE(0x21, 8); // 1980-01-01, so the same palette always gives the same file
    fields.writeUInt32LE(crc32(data), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(data.length, 18);
    fields.writeUInt16LE(nameBytes.length, 22);
    locals.push(Buffer.from("PK\x03\x04", "latin1"), fields, nameBytes, data);

    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), fields, tail, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const escapeXml = (text) =>
  text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[\x00-\x1f]/g, " ");

/** A stable id per name. Names without Latin letters fall back to their code points. */
function slugify(name) {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || Array.from(name.slice(0, 8), (c) => c.codePointAt(0).toString(16)).join("-") || "palette";
}

function buildThemeExtension({ name, stops }, version) {
  const slug = slugify(name);
  const id = `gradient-palette-${slug}`;
  const labels = { light: `${name} Light`, dark: `${name} Dark` };
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const manifest = {
    name: id,
    displayName: `${name} (Gradient Palette)`,
    description: `Light and dark themes made from ${stops.join(", ")} with VSCode Gradient Themes.`,
    version,
    publisher: PUBLISHER,
    engines: { vscode: "^1.75.0" },
    categories: ["Themes"],
    contributes: {
      themes: [
        { label: labels.light, uiTheme: "vs", path: "./themes/light-color-theme.json" },
        { label: labels.dark, uiTheme: "vs-dark", path: "./themes/dark-color-theme.json" },
      ],
    },
  };
  const vsix = zip({
    "extension.vsixmanifest": `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="${id}" Version="${version}" Publisher="${PUBLISHER}"/>
    <DisplayName>${escapeXml(manifest.displayName)}</DisplayName>
    <Description xml:space="preserve">${escapeXml(manifest.description)}</Description>
    <Categories>Themes</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${manifest.engines.vscode}"/>
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
  </Assets>
</PackageManifest>
`,
    "[Content_Types].xml": `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>
`,
    "extension/package.json": json(manifest),
    "extension/themes/light-color-theme.json": json(themeFromPalette(labels.light, "light", stops)),
    "extension/themes/dark-color-theme.json": json(themeFromPalette(labels.dark, "dark", stops)),
  });
  return { extensionId: `${PUBLISHER}.${id}`, fileName: `${id}.vsix`, labels, vsix };
}

module.exports = { PUBLISHER, buildThemeExtension };
