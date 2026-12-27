# Client Setup Guide

This guide covers how to set up the Weather MCP Server with various AI assistants and code editors that support the Model Context Protocol (MCP).

**Remember:** No API keys required for this server! Both NOAA and Open-Meteo APIs are free to use.

## Prerequisites

Before setting up with any client, you need **Node.js 22.7.0 or newer** installed. This applies to the stdio server and to the remote HTTP server (`weather-mcp-http`).

There are two exceptions. The Claude Desktop file on macOS and Windows needs none, because Claude Desktop includes its own Node.js (see [Install the bundle](#install-the-bundle)). The Docker image needs Docker or Podman in place of Node.js (see [Option 3](#option-3-docker-or-podman)).

Clock rules come with Node.js. Node.js 22.23.5, 24.24.0 and newer know the changes of 2026 in western Canada and Morocco. On an older one the server corrects the present time there, and past dates can still be one hour off.

## Installation Options

You have three options for installing the Weather MCP Server. (Claude Desktop on macOS and Windows has one more: a file you open, with no Node.js and no JSON. See [Install the bundle](#install-the-bundle).)

### Option 1: Via npm/npx (Recommended)

**No installation needed** - Use npx to run the server:
```bash
npx -y @dangahagan/weather-mcp
```

Or install globally:
```bash
npm install -g @dangahagan/weather-mcp
```

**Smaller install (optional):** `mqtt` is an optional dependency used only by
`get_lightning_activity`. Declining it drops 42 packages (163 → 121):

```bash
npm install -g @dangahagan/weather-mcp --omit=optional
```

Lightning then reports that the package is missing — both from
`get_lightning_activity` and in `get_weather_summary`'s optional `lightning`
section — and every other tool is unaffected. Reinstall without the flag to get
it back. Source builds still use a plain `npm install`: TypeScript needs
`mqtt`'s bundled declarations at build time even though the emitted server loads
the package only when lightning is requested. See
[Optional dependency](./CONFIGURATION.md#optional-dependency) for the details.

### Option 2: From Source

Clone and build from source:
```bash
git clone https://github.com/weather-mcp/weather-mcp.git
cd weather-mcp
npm install
npm run build
```

Then note the absolute path to your `weather-mcp/dist/index.js` file. Point your MCP client at `node /absolute/path/to/weather-mcp/dist/index.js`.

### Option 3: Docker or Podman

No Node.js needed. The image is `ghcr.io/weather-mcp/weather-mcp`, for `linux/amd64` and `linux/arm64`. This client configuration runs it and passes one setting through:

```json
{
  "mcpServers": {
    "weather": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "-v",
        "weather-mcp-data:/home/node/.weather-mcp",
        "-e",
        "ENABLED_TOOLS=all",
        "ghcr.io/weather-mcp/weather-mcp:latest"
      ]
    }
  }
}
```

Each setting you want goes in as another `"-e", "NAME=value"` pair before the image name. To use Podman, put `podman` in `command`.

Things to know:

- **`-i` is required.** The server reads your client's messages from standard input. Without `-i` it exits at once and the client gets no reply. Nothing in the log names the flag.
- **The named volume keeps saved locations.** The default tool set (`basic`) has no `save_location`, so the example sets `ENABLED_TOOLS=all`. Leave the volume and that setting out if you do not save locations.
- **Do not add `--user` with a named volume.** The volume's folder is owned by user id 1000, with mode 0700, so any other user cannot read or write it. The error then says that the server does not have permission to read the saved locations file.
- **A folder on your machine instead of a volume.** Create it first, and make sure user id 1000 can write to it. If it does not exist, Docker creates it as root, and saving fails with `Failed to save locations to /home/node/.weather-mcp/locations.json`. If another id owns the folder, add `--user ID:ID` with that id.
- **Rootless Podman with a folder on your machine** needs `--userns=keep-id:uid=1000,gid=1000`. Without it your own id becomes root inside the container, and the folder is not writable. On a system with SELinux, add `:z` to the volume (`-v /path/to/folder:/home/node/.weather-mcp:z`). Without it, SELinux refuses access. `:z` relabels the folder, so use it only on a folder made for this.
- **Pin a tag if you want a fixed version.** `latest` is the newest release. A version tag such as `1.79.2` (no `v`) stays put. To pin by digest, use `ghcr.io/weather-mcp/weather-mcp@sha256:<digest>`.
- **Check where it came from.** Each release image carries signed build provenance: `gh attestation verify oci://ghcr.io/weather-mcp/weather-mcp:<version> --repo weather-mcp/weather-mcp`.
- **Build it yourself:** `git clone https://github.com/weather-mcp/weather-mcp.git && cd weather-mcp && docker build -t weather-mcp .`, then run `weather-mcp` in place of the published name.
- **The image does not update itself.** Run `docker pull ghcr.io/weather-mcp/weather-mcp:latest`, then restart your client.
- **Read-only.** The server also runs with `--read-only --cap-drop ALL` (keep the volume).

The image is about 220 MB, for `linux/amd64` and `linux/arm64`, and runs as user id 1000. It is built on `node:24-alpine`, the official Node.js image, with the digest written in the Dockerfile. The slim image is 61 MB larger. Node 26 became an LTS line only in late 2026. A distroless image has no shell or `wget`, which the smoke test and the documented health check use.

The image holds the stdio server, so the same configuration works in every client below: use it in place of the `npx` entry. To serve many people over HTTP, see [Remote Hosting](./REMOTE_HOSTING.md#running-it).

### Settings

Every setting is optional and goes in the client's `env` block, shown in the examples below. To keep settings in a `.env` file instead, add `"DOTENV_CONFIG_PATH": "/path/to/weather-mcp.env"` to that block. The server reads only that file. It never reads a `.env` from its working directory, because a client starts it inside whatever project is open. A setting in the `env` block wins over the same one in the file. Every setting is described in [CONFIGURATION.md](./CONFIGURATION.md).

---

## Claude Desktop

**Platform:** macOS, Windows, Linux
**Official Docs:** https://modelcontextprotocol.io/docs/develop/connect-local-servers

### Configuration File Location

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **Linux:** `~/.config/Claude/claude_desktop_config.json`

### Install the bundle

**Platform:** macOS and Windows. Claude Desktop on these systems includes its own Node.js, so you need none.

This file has been checked with plain Node.js (22 and 24, and the server's start-up exchange on 22.7.0). **It has not been tried in Claude Desktop itself.** If you try it, please report what you see on the [issue tracker](https://github.com/weather-mcp/weather-mcp/issues).

1. Download [`weather-mcp.mcpb`](https://github.com/weather-mcp/weather-mcp/releases/latest/download/weather-mcp.mcpb). The file is about 8 MB and unpacks to about 27 MB. It is not signed.
2. Double-click the file. Or, in Claude Desktop, go to Settings > Desktop app, select **Manage** next to **Extensions**, and drag the file onto that page. Then select **Install** and confirm.
3. To change a setting later, open the extension from the same **Manage** page.

A new release is attached to its GitHub release a few minutes after the release is published. Until then the download link answers 404. Try again later.

**Settings.** All six are optional. Claude Desktop shows them under these titles:

| Title | Default | What it does |
|-------|---------|--------------|
| Units | `imperial` | `imperial` or `metric`. |
| Tools | `basic` | `basic` (a small starter set), `standard`, `full` or `all`, or a list such as `basic,+air_quality`. More tools use more of each conversation. A misspelled name is ignored, and with no valid name the server starts with no tools. |
| NCEI token (optional) | empty | US climate normals from NCEI's own service. Free registration. Empty uses the keyless source. |
| NASA FIRMS map key (optional) | empty | Wildfire detections for up to 5 days. Free registration. Empty gives the last 24 hours. Needs the wildfire tool (`+wildfire` in Tools). |
| Google Pollen key (optional) | empty | Pollen outside Europe. Needs a Google Cloud billing account. Needs the air quality tool (`+air_quality` in Tools). |
| Google Weather key (optional) | empty | Official alerts in more countries. Needs a Google Cloud billing account. |

Any other setting in the [Settings](#settings) section needs the JSON route below.

**Updates are by hand.** An extension you install from a file is not updated for you. To update, download the new file and install it the same way.

**Restart after a settings change.** Upstream reports that a saved setting may need a full quit and reopen of Claude Desktop before it takes effect ([modelcontextprotocol/mcpb#304](https://github.com/modelcontextprotocol/mcpb/issues/304)). We have not checked this.

**Keys on the settings page.** Upstream also reports that the settings page can show a value marked as sensitive in plain text ([modelcontextprotocol/mcpb#244](https://github.com/modelcontextprotocol/mcpb/issues/244)). We have not checked this either. Do not enter a key while someone can see your screen.

What the server sends to other services is in [SECURITY.md](../SECURITY.md#what-leaves-your-machine-and-what-stays-on-it).

If you want a setting the bundle does not list, or Linux, use the JSON route below.

### Quick Setup (JSON file)

1. Open Claude Desktop Settings from the menu bar (Claude > Settings...)
2. Go to the **Developer** tab
3. Click **Edit Config** to open the configuration file
4. Add the weather server configuration:

**Using npx (recommended):**
```json
{
  "mcpServers": {
    "weather": {
      "command": "npx",
      "args": ["-y", "@dangahagan/weather-mcp"]
    }
  }
}
```

**Or from source (if you built manually):**
```json
{
  "mcpServers": {
    "weather": {
      "command": "node",
      "args": ["/absolute/path/to/weather-mcp/dist/index.js"]
    }
  }
}
```

5. Save the file and **restart Claude Desktop**
6. Look for the 🔌 MCP icon in the chat interface to confirm the server is connected

---

## Claude Code (CLI)

**Platform:** macOS, Windows, Linux
**Official Docs:** https://docs.claude.com/docs/claude-code

### Configuration File Location

- **macOS/Linux:** `~/.config/claude-code/mcp_settings.json`
- **Windows:** `%APPDATA%\claude-code\mcp_settings.json`

### Setup Instructions

1. Create or edit the `mcp_settings.json` file at the location above
2. Add the weather server configuration:

**Using npx (recommended):**
```json
{
  "mcpServers": {
    "weather": {
      "command": "npx",
      "args": ["-y", "@dangahagan/weather-mcp"]
    }
  }
}
```

**Or from source (if you built manually):**
```json
{
  "mcpServers": {
    "weather": {
      "command": "node",
      "args": ["/absolute/path/to/weather-mcp/dist/index.js"]
    }
  }
}
```

3. Restart Claude Code
4. The weather tools will be automatically available in your session

---

## Cline (VS Code Extension)

**Platform:** VS Code on macOS, Windows, Linux
**Extension:** https://marketplace.visualstudio.com/items?itemName=saoudrizwan.claude-dev
**Official Docs:** https://docs.cline.bot/mcp/configuring-mcp-servers

### Setup Instructions

1. Install the Cline extension in VS Code
2. Open the Cline panel in VS Code
3. Click the **MCP Servers** icon at the top navigation bar
4. Click **Configure MCP Servers** button (opens `cline_mcp_settings.json`)
5. Add the weather server configuration:

```json
{
  "mcpServers": {
    "weather": {
      "command": "node",
      "args": ["/absolute/path/to/weather-mcp/dist/index.js"],
      "disabled": false
    }
  }
}
```

6. Save the file - Cline will automatically reload the configuration
7. The weather tools will appear in Cline's MCP tools list

### Optional: Allow Tools Without Confirmation

To enable specific tools to run without asking for permission each time:

```json
{
  "mcpServers": {
    "weather": {
      "command": "node",
      "args": ["/absolute/path/to/weather-mcp/dist/index.js"],
      "alwaysAllow": ["get_forecast", "get_current_conditions", "get_historical_weather"],
      "disabled": false
    }
  }
}
```

---

## Cursor

**Platform:** macOS, Windows, Linux
**Website:** https://cursor.com
**Docs:** Uses VS Code-compatible MCP configuration

### Setup Instructions

#### Install button (quickest)

[![Install in Cursor](https://img.shields.io/badge/Install_in-Cursor-000000)](https://cursor.com/install-mcp?name=weather&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBkYW5nYWhhZ2FuL3dlYXRoZXItbWNwQGxhdGVzdCJdfQ%3D%3D)

Cursor opens and asks you to confirm. The button runs the server with `npx`, so you need Node.js 22.7.0 or newer.

#### Method 1: Using Cursor Settings

1. Open Cursor
2. Go to **Settings** (Cmd/Ctrl + ,)
3. Navigate to **Tools & Integrations**
4. Click **New MCP Server**
5. Enter the configuration:
   - **Name:** `weather`
   - **Command:** `node`
   - **Args:** `/absolute/path/to/weather-mcp/dist/index.js`

#### Method 2: Manual Configuration File

1. Create or edit `~/.cursor/mcp.json`
2. Add the weather server configuration:

```json
{
  "mcpServers": {
    "weather": {
      "command": "node",
      "args": ["/absolute/path/to/weather-mcp/dist/index.js"]
    }
  }
}
```

3. Restart Cursor
4. The weather tools will be available globally across all projects

---

## Zed Editor

**Platform:** macOS, Windows, Linux
**Website:** https://zed.dev
**Official Docs:** https://zed.dev/docs/ai/mcp

**Note:** MCP support in Zed is currently in preview. You may need to use Zed Preview for full MCP functionality.

### Setup Instructions

#### Method 1: Using Zed Settings UI

1. Open Zed
2. Go to **Settings** (Cmd/Ctrl + ,)
3. Navigate to **AI** settings
4. Find the **Context Servers** section
5. Click **+ Add Context Server**
6. Enter the configuration:
   - **Name:** `weather`
   - **Command:** `node`
   - **Args:** `/absolute/path/to/weather-mcp/dist/index.js`

#### Method 2: Manual Settings Configuration

1. Open Zed settings (Cmd/Ctrl + ,)
2. Switch to the JSON view
3. Add the `context_servers` section:

```json
{
  "context_servers": {
    "weather": {
      "settings": {},
      "command": {
        "path": "node",
        "args": ["/absolute/path/to/weather-mcp/dist/index.js"]
      }
    }
  }
}
```

4. Save and restart Zed
5. Open the **Agent Panel** and check the settings view
6. Verify the indicator dot next to "weather" is **green** (server is active)

---

## VS Code (GitHub Copilot)

**Platform:** macOS, Windows, Linux
**Extension:** GitHub Copilot
**Official Docs:** https://code.visualstudio.com/docs/copilot/customization/mcp-servers

### Setup Instructions

#### Install button (quickest)

[![Install in VS Code](https://img.shields.io/badge/Install_in-VS_Code-007ACC)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522weather%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522%2540dangahagan%252Fweather-mcp%2540latest%2522%255D%257D)
[![Install in VS Code Insiders](https://img.shields.io/badge/Install_in-VS_Code_Insiders-24BFA5)](https://vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522weather%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522%2540dangahagan%252Fweather-mcp%2540latest%2522%255D%257D)

VS Code opens and shows you the server's settings before it installs anything. The button runs the server with `npx`, so you need Node.js 22.7.0 or newer.

#### Method 1: Guided setup

1. Open the Command Palette (Cmd/Ctrl + Shift + P) and run **MCP: Add Server**
2. Choose the option for a command (stdio)
3. Enter the command `npx -y @dangahagan/weather-mcp@latest`
4. Enter `weather` as the server ID
5. Choose **Global**, then **Copilot Global**, to use the server in all your workspaces

#### Method 2: Configuration file

1. Create or edit one of these files:
   - **All your workspaces:** `~/.copilot/mcp-config.json`
   - **One project:** `.mcp.json` in the project's root folder
2. Add the weather server configuration:

```json
{
  "mcpServers": {
    "weather": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@dangahagan/weather-mcp@latest"],
      "tools": ["*"]
    }
  }
}
```

The weather tools are then available in Copilot Chat. VS Code can ask you to trust the server first.

VS Code no longer recommends `.vscode/mcp.json` for new setups.

---

## LM Studio

**Platform:** macOS, Windows, Linux
**Website:** https://lmstudio.ai

### Setup Instructions

1. Open LM Studio
2. Navigate to the **MCP Settings** or **Tools** section
3. Look for an `mcp.json` configuration file or MCP server settings
4. Add the weather server configuration:

```json
{
  "mcpServers": {
    "weather": {
      "command": "node",
      "args": ["/absolute/path/to/weather-mcp/dist/index.js"]
    }
  }
}
```

5. Save and restart LM Studio
6. When the AI makes a tool call, you'll see a confirmation UI before execution

---

## Postman

**Platform:** Desktop app or web
**Website:** https://www.postman.com

Postman can integrate with existing MCP config files from Claude, VS Code, and other clients.

### Setup Instructions

1. Open Postman
2. Navigate to the **AI Integration** or **MCP** section
3. Import your existing MCP configuration file, or create a new one
4. Add the weather server configuration:

```json
{
  "mcpServers": {
    "weather": {
      "command": "node",
      "args": ["/absolute/path/to/weather-mcp/dist/index.js"]
    }
  }
}
```

5. Postman will automatically detect available tools, prompts, and resources

---

## Remote server (Streamable HTTP)

Every section above starts the server as a local process. If you run `weather-mcp-http` on another
machine instead, behind a reverse proxy and an OAuth authorization server, a client connects to its
URL. Setting up that server is covered in **[REMOTE_HOSTING.md](./REMOTE_HOSTING.md)**. The examples
below use `https://weather.example.net/mcp` as the public URL.

Each client logs in through your authorization server the first time it connects: the server
answers `401`, the client reads the protected-resource document it points to, and opens the
authorization server's login page. Whether the client registers itself or needs a client you
create by hand depends on the client and on your authorization server.

### Claude Code

```bash
claude mcp add --transport http weather https://weather.example.net/mcp
```

Then run `/mcp` in a Claude Code session and choose the server to authenticate. A browser window
opens for the login.

### claude.ai (custom connector)

In claude.ai, add a custom connector and give it the public URL
(`https://weather.example.net/mcp`). claude.ai starts the OAuth login when you connect. The server
must be reachable from the internet, because claude.ai connects from Anthropic's servers, not from
your machine.

### Other clients

Any MCP client that supports the Streamable HTTP transport and OAuth can connect the same way: give
it the public URL. A client that supports only stdio cannot connect to `weather-mcp-http`; use the
local setup above instead.

---

## Testing Your Setup

After configuring any client, test the connection with these simple queries:

1. **Test forecast:**
   > "What's the weather forecast for San Francisco?" (37.7749, -122.4194)

2. **Test current conditions:**
   > "What are the current weather conditions in New York?" (40.7128, -74.0060)

3. **Test historical data:**
   > "What was the weather in Chicago on January 1, 2024?" (41.8781, -87.6298)

   The default `basic` tool set has no historical tool. With the Claude Desktop bundle, add `+historical` to the Tools setting first, or skip this test.

---

## Troubleshooting

### Server Not Connecting

The first three checks apply to the JSON route. If you installed the bundle, skip to step 4 and check that the extension is on (Settings > Desktop app, **Manage** next to **Extensions**).

1. **Verify the path (JSON route only):** Make sure the path to `dist/index.js` is absolute and correct
2. **Check Node.js (JSON route only):** Ensure Node.js 22.7.0 or newer is installed: `node --version`
3. **Rebuild the project (JSON route only):** Run `npm run build` in the weather-mcp directory
4. **Restart the client:** Most clients need a restart after configuration changes
5. **Check logs:** Look for MCP-related errors in your client's console/logs

### Tools Not Appearing

1. **Look for MCP indicators:** Most clients show an icon or status when MCP servers are connected
2. **Check server status:** In clients with UI (like Zed), verify the server indicator is green
3. **Permissions:** Some clients (like Cline) may require you to approve tool usage first
4. **Configuration syntax (JSON route only):** Verify your JSON configuration is valid (no trailing commas, proper quotes)

### "No historical data available" Errors

- **Recent dates (last 7 days):** Ensure you're using US coordinates
- **Older dates (>7 days):** Should work globally back to 1940
- **Very recent (last few days):** The archive has values up to the present hour. The newest are from a weather model and can still change

---

## Additional Resources

- **MCP Official Documentation:** https://modelcontextprotocol.io
- **MCP Server Directory:** https://github.com/modelcontextprotocol/servers
- **Find More MCP Servers:**
  - https://smithery.ai
  - https://glama.ai/mcp/servers
  - https://mcpindex.net

---

## Need Help?

If you encounter issues with this MCP server:
1. Check [Coverage & Limitations](./COVERAGE.md) for what the data can and cannot tell you
2. Review the [Testing Guide](./testing/TESTING_GUIDE.md) for debugging tips
3. Open an issue on GitHub with details about your client and error messages
