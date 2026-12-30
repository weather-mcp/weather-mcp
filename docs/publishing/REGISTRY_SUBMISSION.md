# MCP Registry Submission Guide

This guide covers submitting the Weather MCP Server to various MCP registries for increased discoverability.

## Overview

This server uses two MCP registries:

1. **GitHub MCP Registry** (Official) - Primary discovery source
2. **Glama.ai** - Public directory of MCP servers, with a score and an owner page for each listing

## Prerequisites Completed ✅

- [x] npm package published: `@dangahagan/weather-mcp` (v0.1.1 with mcpName field)
- [x] GitHub repository public: https://github.com/weather-mcp/weather-mcp
- [x] GitHub release created: v0.1.1
- [x] `server.json` configuration file added (updated to 2025-10-17 schema)

## Submission Status

### ✅ GitHub MCP Registry (Official) - COMPLETED
- **Status:** Successfully published
- **Registry URL:** https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dgahagan/weather-mcp
- **Namespace:** `io.github.dgahagan/weather-mcp`
- **Submitted:** November 5, 2025

### 🔄 Glama.ai - READY TO CLAIM
- **Status:** `glama.json` is in the repository root. The listing still has to be claimed (section 2)
- **Check Status:** https://glama.ai/mcp/servers (search for "weather-mcp")

### ❌ Smithery.ai - NO LONGER A PLACE TO PUBLISH
- **Status:** Not listed there
- **Reason:** Smithery is now part of Arcade. Its server URLs, API, accounts, API keys, CLI and SDKs stopped on October 31, 2026. The site stays as a chosen set of servers with no public form to submit to, and nothing reads a `smithery.yaml`. Source: https://smithery.ai/future

---

## 1. GitHub MCP Registry (Official)

**Website:** https://github.com/modelcontextprotocol/registry

### Why Submit Here?
- ✅ Official community-driven registry
- ✅ Primary source for MCP server discovery
- ✅ Most authoritative listing
- ✅ Referenced by other tools and platforms

### Submission Process

The server is already listed. Each release adds its new version by hand, after npm serves that version. There is no pull request and no review. CI cannot do this step: GitHub Actions signs in as the `io.github.weather-mcp/*` namespace, and this server is registered under `io.github.dgahagan/*`.

You need the `mcp-publisher` binary in the project root (it is not in git) and a `server.json` with the new version. [PUBLISHING.md, step 5](./PUBLISHING.md#step-5-update-official-mcp-registry) says how to get the binary and lists the common errors.

From the project root:

```bash
# Always log in first: the token expires between releases
./mcp-publisher login github

# Then publish the version in server.json
./mcp-publisher publish
```

The login shows a code to enter at https://github.com/login/device. Sign in as `dgahagan`, the owner of the namespace.

To check the result, look for the new version with `"isLatest": true`:

```bash
curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dgahagan/weather-mcp" | python3 -m json.tool
```

### Namespace

Your server will be listed as:
```
io.github.dgahagan/weather-mcp
```

### Documentation

Full guide: https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx

---

## 2. Glama.ai

**Website:** https://glama.ai/mcp/servers

### Why Submit Here?
- ✅ Good search and discovery
- ✅ Detailed server information
- ✅ User reviews and ratings

### Submission Process

An organization owns this repository, so Glama cannot tell from GitHub alone who may manage the listing. The `glama.json` file in the repository root answers that: `maintainers` lists the GitHub usernames with permission. The file also counts towards the listing's score. It has no version, so a release does not change it.

To claim the listing, as a person named in `glama.json`:

1. Sign in at https://glama.ai and connect your GitHub account
2. Open the server's listing. If there is none, submit the repository first: https://github.com/weather-mcp/weather-mcp
3. Open the listing's `/admin` page

Glama reads `glama.json` the next time it syncs the repository. If it does not recognize you, run the claim step again after the sync.

Glama's own guide: https://glama.ai/mcp/faq

---

## Recommended Submission Order

1. **First:** GitHub MCP Registry (official, most important)
2. **Second:** Glama.ai

---

## After Submission

### Monitor Your Listings

- **GitHub Registry:** Check that the newest version has `"isLatest": true`
- **Glama:** Watch for user reviews and questions

### Update Your README

Once approved, add registry badges:

```markdown
[![GitHub MCP Registry](https://img.shields.io/badge/MCP-Registry-blue)](https://github.com/modelcontextprotocol/registry)
```

### Keep Your Listings Updated

When you release new versions:

1. Release the npm package as [PUBLISHING.md](./PUBLISHING.md) says: the pushed tag publishes it, never a manual `npm publish`
2. Create GitHub release
3. Publish the new version to the MCP registry by hand (section 1). It does not detect a new npm version
4. Glama reads the repository itself, so it needs no step

---

## Troubleshooting

### GitHub Registry

**Issue:** Namespace ownership errors
**Solution:** Ensure you're authenticated as `dgahagan` on GitHub

**Issue:** server.json validation errors
**Solution:** Check schema at https://static.modelcontextprotocol.io/schemas/2025-10-17/server.schema.json

### Glama

**Issue:** Not showing up
**Solution:** Submit the repository on https://glama.ai/mcp/servers

**Issue:** Glama does not recognize you as the owner
**Solution:** Check that your GitHub username is in `glama.json` on `main`, then claim the listing again

---

## Quick Start Commands

```bash
# For the MCP registry, from the project root
./mcp-publisher login github
./mcp-publisher publish

# Verify submissions
# Check the MCP registry: https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dgahagan/weather-mcp
# Check Glama: https://glama.ai/mcp/servers
```

---

## Benefits of Registry Submission

Once submitted to registries, users will:

- **Discover** your server through registry search
- **Install** with one command via registry tools
- **Trust** your server more (vetted by registries)
- **Update** automatically when you release new versions

Your server's discoverability will increase significantly!

---

## Support

- **GitHub Registry Issues:** https://github.com/modelcontextprotocol/registry/issues
- **Glama Support:** Through their platform or GitHub

---

## Files Added for Registry Submission

- ✅ `server.json` - GitHub MCP Registry configuration
- ✅ `glama.json` - Names who may manage the Glama listing
- ✅ `package.json` - Already configured for npm
- ✅ `README.md` - Comprehensive documentation
