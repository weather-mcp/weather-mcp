# Home Assistant, n8n and LangChain

**On this page:** [Home Assistant](#home-assistant) · [n8n](#n8n) · [LangChain](#langchain)

This server has two commands. `weather-mcp` runs as a local process and speaks stdio. `weather-mcp-http` answers over the network, and only behind your own OAuth authorization server. Which one you can use depends on the product:

| Product | Starts `npx` itself | Connects to a URL |
|---|---|---|
| Home Assistant | No | Yes, with OAuth. For the local command it needs a bridge |
| n8n | No | Yes, with OAuth |
| LangChain | Yes | Yes |

For chat apps and editors, see [CLIENT_SETUP.md](./CLIENT_SETUP.md).

The LangChain code and the bridge command on this page were run against this server. The steps inside Home Assistant and n8n follow those products' documentation and have not been tried here, so [tell us](https://github.com/weather-mcp/weather-mcp/issues) if one is wrong.

> **This is not an official warning service.** Do not use it as the only trigger for a safety alarm. A missing banner or section is never an all-clear.

---

## Home Assistant

Home Assistant connects to MCP servers over the network and cannot start a local command. This is the same for every type of installation. Choose one of two ways:

- **A. A bridge on the same machine.** For Home Assistant Container with host networking (`--network=host`), where you can also run programs on the host.
- **B. The remote server with OAuth.** For Home Assistant OS, or when the weather server runs on another machine.

### What you need

- Home Assistant 2026.2 or newer, with a conversation agent that uses AI and can use AI tools. The integration itself is older, but earlier releases do not speak Streamable HTTP, which this guide uses.
- For A: Node.js 22.7.0 or newer, and [mcp-proxy](https://github.com/sparfenyuk/mcp-proxy), the bridge that the Home Assistant documentation names. It is a separate project (MIT licence). Install it with `pipx install mcp-proxy`.
- For B: `weather-mcp-http` behind a reverse proxy and an OAuth authorization server, as in [REMOTE_HOSTING.md](./REMOTE_HOSTING.md). Create a client for Home Assistant in the authorization server, because Home Assistant asks for a client ID and a client secret. Its redirect address is `https://my.home-assistant.io/redirect/oauth`, unless you turned off the My Home Assistant integration. Home Assistant before 2026.12 does not send the address of the weather server (`resource`) when it signs in, so set the token audience for that client in your authorization server.

### The setting to copy

For A, start the bridge on the machine that runs Home Assistant, and keep it running:

```bash
mcp-proxy --host 127.0.0.1 --port 8765 --env WEATHER_UNITS metric -- npx -y @dangahagan/weather-mcp@latest
```

Then, in Home Assistant:

1. Go to **Settings > Devices & services > Add integration** and choose **Model Context Protocol Client**. The integration named only *Model Context Protocol* does the opposite: it lets an AI app control Home Assistant.
2. Enter the URL. For A it is `http://127.0.0.1:8765/mcp`. For B it is your public URL, for example `https://weather.example.net/mcp`. Home Assistant then asks for the client ID and secret, and you sign in.
3. In **Devices & services**, open the integration of your conversation agent and select the cogwheel next to the agent. Under **AI tools**, select the weather server, then **Submit**.

### A first question to try

Ask Assist: *"What is the weather forecast for Denver for the next three days?"*

### Limits

- **The bridge in A has no login.** Home Assistant has no field for a fixed token, so any program on that machine can use the bridge, and with the saved-location tools turned on it can read and change your saved places. Keep the address `127.0.0.1`. For access from another machine, use B.
- Home Assistant uses the tools only. It does not use this server's prompts.
- It gives the tools to a conversation agent. It does not create weather entities or sensors.
- It reads the tool list every 30 minutes, so a change of `ENABLED_TOOLS` can take that long to show.

Official page: [Model Context Protocol Client](https://www.home-assistant.io/integrations/mcp/)

---

## n8n

n8n's own MCP nodes connect to a URL. They have no setting to start a local command, so n8n cannot run `npx` for this server. The direct way is `weather-mcp-http` with OAuth.

### What you need

- `weather-mcp-http` behind a reverse proxy and an OAuth authorization server, as in [REMOTE_HOSTING.md](./REMOTE_HOSTING.md), at an address that n8n can reach.
- An authorization server that lets n8n register itself, or a client that you create there by hand with the redirect URL that n8n shows in the credential.
- For questions in plain words: an **AI Agent** node with a chat model.

### The setting to copy

Add an **MCP Client Tool** node to the AI Agent node, and set:

| Field | Value |
|---|---|
| Endpoint | `https://weather.example.net/mcp` (your public URL) |
| Server Transport | HTTP Streamable |
| Authentication | MCP OAuth2 |
| Tools to Include | All, or only the ones that you need |

In the MCP OAuth2 credential, leave **Register Client Automatically** on if your authorization server supports it. If not, turn it off and enter the authorization URL, token URL, client ID and client secret. Leave **Resource URL** empty, so that n8n finds it, or enter your public URL exactly as the server has it.

To use one weather tool as a normal workflow step, with no AI model, use the **MCP Client** node with the same values.

### A first question to try

Send the agent: *"What is the weather forecast for Denver for the next three days?"* With the **MCP Client** node, choose the tool `get_forecast`, set **Input Mode** to **JSON**, and enter:

```json
{ "latitude": 39.74, "longitude": -104.99, "days": 3 }
```

### Limits

- **n8n in a container** cannot reach a program on `127.0.0.1` of the host. Inside the container, that address is the container itself.
- **n8n on your own computer, installed with npm,** can use the bridge from [Home Assistant, way A](#home-assistant) in place of the remote server. Set a token of your own in the variable `MCP_PROXY_AUTH_TOKEN` before you start the bridge, and choose **Bearer Auth** with that token in n8n. The n8n documentation does not name this bridge.
- If you turned on n8n's SSRF protection, it blocks private and local addresses. Allow the host name of your weather server there.
- Older versions of the node show only an **SSE Endpoint** field. `weather-mcp-http` does not offer SSE, so add a new node.

Official page: [MCP Client Tool node](https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.toolmcp/)

---

## LangChain

LangChain can start the server itself, so there is nothing else to run.

The older package `langchain-mcp-adapters` is no longer maintained. MCP support is now in LangChain, as `langchain.mcp`, and this guide uses that.

### What you need

- Python with `langchain[mcp]` 1.4.0 or newer: `pip install "langchain[mcp]"`
- Node.js 22.7.0 or newer, with `npx` on the path.
- For the agent only: a chat model that can call tools, and its LangChain package.

### The setting to copy

This lists the tools and gets one forecast. It needs no model and no key.

```python
import asyncio

from langchain.mcp import MCPAdapter

config = {
    "mcpServers": {
        "weather": {
            "command": "npx",
            "args": ["-y", "@dangahagan/weather-mcp@latest"],
            "env": {"WEATHER_UNITS": "metric"},
        }
    }
}


async def main():
    async with MCPAdapter(config) as adapter:
        tools = {tool.name: tool for tool in await adapter.list_tools()}
        print(sorted(tools))

        answer = await tools["get_forecast"].ainvoke(
            {"latitude": 39.74, "longitude": -104.99, "days": 3}
        )
        print(answer[0]["text"])


asyncio.run(main())
```

### A first question to try

To let a model choose the tool, add `from langchain.agents import create_agent` at the top and put this inside the `async with` block. Replace `YOUR_MODEL` with the name of your model:

```python
        agent = create_agent("YOUR_MODEL", list(tools.values()))
        result = await agent.ainvoke(
            {
                "messages": [
                    {
                        "role": "user",
                        "content": "What is the weather forecast for Denver for the next three days?",
                    }
                ]
            }
        )
        print(result["messages"][-1].content)
```

### Limits

- `langchain.mcp` is in beta. It prints a warning, and its API may change.
- The server does not see most variables of your shell. Put every setting in the `env` block, as with `WEATHER_UNITS` above.
- `MCPAdapter` gives you the tools. It does not support this server's prompts.
- For a remote `weather-mcp-http`, give the adapter a client with OAuth in place of `config`, as on LangChain's [authentication page](https://docs.langchain.com/oss/python/langchain/mcp/auth).

Official page: [Model Context Protocol in LangChain](https://docs.langchain.com/oss/python/langchain/mcp)

---

## More settings

The default is a small set of tools. `ENABLED_TOOLS` adds more, for example air quality or saved locations, and every tool adds to what the model has to read. See [CONFIGURATION.md](./CONFIGURATION.md). With the bridge, add `--env NAME VALUE` before the `--`.
