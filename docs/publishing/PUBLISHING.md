# Publishing Guide

This guide covers how to publish the Weather MCP Server to npm, create GitHub releases, and list in MCP registries.

## Quick Start Workflow

For experienced users, here's the recommended publishing workflow:

1. **Pre-release quality checks** → Run code-reviewer & security-auditor in parallel; review reports; fix all CRITICAL/HIGH findings; run test-automator (see "Pre-Release Quality Automation")
2. **Prepare the release (automated)** → Run `./scripts/update-docs-for-release.sh <patch|minor|major|X.Y.Z> ["summary"]`. This bumps `package.json` + `server.json`, promotes the CHANGELOG `[Unreleased]` section (or seeds a draft from conventional commits since the last tag), maintains the CHANGELOG link-reference block (adds the new version's compare-link definition and re-points `[Unreleased]:` at it), updates version, test-count (including the README badge), and tool-count references in CLAUDE.md, README.md, docs/README.md, docs/TOOLS.md, package.json, server.json, and SECURITY.md, re-renders `.github/social-preview.png` if the tool count changed (re-upload it manually at GitHub → Settings → Social preview), and runs `check-doc-versions.sh` (which also fails on an unmapped `src/` module or directory and on a committed home path). Tip: write CHANGELOG notes under `[Unreleased]` as you develop — the script promotes them verbatim.
3. **Review & edit** → `git diff` — especially CHANGELOG wording if it was seeded from commit subjects
4. **Commit & push** → `git add -A && git commit -m "chore: Release vX.Y.Z" && git push origin main`
5. **Build & test** → Run `npm run build` and `npm test`, the offline gate (CI and `publish.yml` re-run it). Run `npm run test:live` once, by hand, and triage any failure
6. **Tag & create GitHub release** → `git tag vX.Y.Z && git push origin vX.Y.Z`, then `gh release create vX.Y.Z`. Publishing the release starts `bundle.yml`, which builds the Claude Desktop file and attaches it ([Step 3.2](#32-the-claude-desktop-bundle))
7. **npm publish (automated)** → Pushing the `vX.Y.Z` tag triggers `.github/workflows/publish.yml`. Two jobs publish the npm package:
   - `build` has read access only. It verifies that the versions match, builds, tests, audits the shipped dependency tree (`npm audit --omit=dev --audit-level=high`) after the tests, packs the package once and smokes that tarball (installs it into an empty project and starts both entries). It then hands on the file and its `sha512` hash.
   - `publish-npm` has no checkout and runs no build. It takes **the same file**, checks its hash, its name and its version against the tag, publishes it to npm with provenance, and then checks that npm serves it with the same `sha512` integrity; a mismatch fails the run.

   A high or critical advisory in a shipped dependency stops the release. There is no bypass flag: a blocked publish is a decision to record in the open in the CHANGELOG's `### Security` section. Auth is via npm Trusted Publishing (OIDC) — configured on npmjs.com under the package's Settings → Trusted Publisher (repo `weather-mcp/weather-mcp`, workflow `publish.yml`); no token or secret needed. Manual fallback: `npm publish --access public`. Two more jobs then start, `image` and `attest-image`: they build and push the container image and sign it ([Step 3.3](#33-the-container-image)).

   To rehearse, run `gh workflow run publish.yml --ref main`: it does the `build` job only and publishes nothing. A manual run uses the workflow file of the ref you name, and a re-run uses its original commit.

   If a job fails:
   - **`build` failed:** it published nothing in that run. Check npm for the version before you retry (`npm view @dangahagan/weather-mcp@X.Y.Z version`), then re-run the failed job.
   - **`publish-npm` failed:** read its *Publish to npm* step first. If it ends with `+ @dangahagan/weather-mcp@X.Y.Z`, the version is out: do not publish it again. Otherwise re-run only the failed job, which takes the same file. GitHub keeps the file for 7 days; after that, use `gh workflow run publish.yml --ref vX.Y.Z`.
   - **The fault is in the workflow file:** a tag cannot move, so fix it on `main` and release the next patch version.

   If *Skip if version already published* finds the version, *Publish to npm* and *Verify publication* do not run. Read the hash, the signing notice and the verify result in the run that published.
8. **Publish to MCP registry (manual)** → Run `./mcp-publisher login github` then `./mcp-publisher publish`. This cannot be automated in CI: GitHub Actions OIDC authenticates the `io.github.weather-mcp/*` namespace (the repo owner), but this server is registered as `io.github.dgahagan/*`, which requires interactive login as the `dgahagan` GitHub user.
9. **Verify** → Check npm, GitHub releases (including that `weather-mcp.mcpb` is attached: [Step 3.2](#32-the-claude-desktop-bundle)), MCP registry, the container image ([Step 3.3](#33-the-container-image)), and documentation consistency (`./scripts/check-doc-versions.sh`). A **⚠ warning on an otherwise green publish run** is not a problem: it means npm accepted and signed the tarball but was still not serving it when the `Verify publication` step finished polling at ~10 minutes. The release shipped and is propagating. Confirm with `curl -s https://registry.npmjs.org/@dangahagan/weather-mcp | jq -r '.["dist-tags"].latest'` — do not re-run the workflow and do not `npm publish` by hand, because the version already exists. To confirm the served bytes as well, compare `npm view @dangahagan/weather-mcp@X.Y.Z dist.integrity` with the integrity that the **Pack** step of the run's `build` job logged; a re-run skips Publish and Verify, so this is the check after a warning.

See detailed instructions below for each step.

---

## Prerequisites

Before you begin:

1. **npm account** - Create at https://www.npmjs.com/signup
2. **npm login** - Run `npm login` in your terminal and verify with `npm whoami`
3. **GitHub CLI (optional)** - Install via `brew install gh` for faster releases
4. **mcp-publisher** - Binary should be in project root (see section 5.2)
5. **GitHub repository** - Public repo at github.com/weather-mcp/weather-mcp

---

## Release Checklist

**Use this checklist for every release to ensure nothing is missed:**

### Pre-Release
- [ ] The offline gate passes (`npm test`: unit + integration)
- [ ] The live tests were run once and any failure triaged (`npm run test:live`)
- [ ] README.md is up to date
- [ ] CHANGELOG.md is updated with release notes
- [ ] All changes committed to main branch
- [ ] **Run code-reviewer and security-auditor agents in parallel** → Generate reports
- [ ] **Review generated reports** → `.devdocs/reports/CODE_REVIEW.md` and `SECURITY_AUDIT.md`
- [ ] **Fix all CRITICAL/HIGH issues** → Address findings from both reports
- [ ] **Commit fixes** → `git commit -m "fix/security: Address findings for vX.X.X"`
- [ ] **Run test-automator agent** → Enhance test coverage based on fixes
- [ ] Verification passed: build succeeds, all tests pass, no critical vulnerabilities
- [ ] All pre-release fixes committed (see "Pre-Release Quality Automation" for details)

### Documentation Updates (see "Pre-Release Documentation Update")
- [ ] **Run documentation version check** → `./scripts/check-doc-versions.sh` (fails on an unmapped module/directory or a committed home path)
- [ ] **Update CHANGELOG.md** → Add new version entry with release notes
- [ ] **Update README.md** → Update test counts, feature descriptions, remove outdated version references
- [ ] **Update CLAUDE.md** → Update version, test count, last updated date; add new `src/` files to the map in `docs/ARCHITECTURE.md`
- [ ] **Update docs/README.md** → Update version and test count
- [ ] **Check the GitHub About text** → `./scripts/check-doc-versions.sh` warns when its tool count is wrong; fix it after the release with `gh repo edit`
- [ ] **Create TEST_COVERAGE_REPORT** → (if minor/major release) Document new test coverage
- [ ] **Update CODE_REVIEW.md** → (if major release or significant changes) Reflect current code quality
- [ ] **Update SECURITY_AUDIT.md** → (if major release or security changes) Reflect current security posture
- [ ] **Re-run version check** → `./scripts/check-doc-versions.sh` should pass with 0 errors (including no unmapped module/directory and no home path)
- [ ] All documentation updates committed

### Version Updates
- [ ] **package.json** version incremented (e.g., 0.3.0 → 0.4.0)
- [ ] **server.json** version incremented (must match package.json)
- [ ] **server.json** description updated (if needed, ≤100 chars)
- [ ] Version update committed and pushed to GitHub

### Build & Test
- [ ] Build successful (`npm run build`)
- [ ] Dry run checked (`npm pack --dry-run`)
- [ ] Expected files included (dist/, README.md, LICENSE, package.json)

### Publishing
- [ ] `publish.yml` run for the tag is green (it publishes to npm; do not run `npm publish` by hand)
- [ ] npm publication verified (`npm view @dangahagan/weather-mcp version`)
- [ ] Git tag created (if not already)
- [ ] GitHub release created with release notes
- [ ] `bundle.yml` run is green and `weather-mcp.mcpb` is on the release (see [Step 3.2](#32-the-claude-desktop-bundle))
- [ ] `image` and `attest-image` runs are green, and the image checks pass (see [Step 3.3](#33-the-container-image))
- [ ] MCP Registry updated (`./mcp-publisher publish`)
- [ ] MCP Registry verified (check `isLatest: true`)

### Post-Release
- [ ] Installation tested: `npx @dangahagan/weather-mcp@latest`
- [ ] MCP client configuration tested (Claude Code, Claude Desktop, etc.)
- [ ] Release announced (if applicable)

---

## Pre-Release Quality Automation

**⚠️ CRITICAL: Run this workflow BEFORE Step 0 (version bumping)**

To avoid shipping releases with unreviewed code quality, security issues, or inadequate tests, run these three specialized agents. This automated review catches issues early and ensures consistent release quality.

**Time estimate:** 30-60 minutes (including fixes)

### Agent Workflow

**Important:** Each agent will **completely replace** (not append to) its output file to ensure a clean, current assessment for the new release. This prevents confusion between old and new findings and provides a clear snapshot of the current version's status.

**Parallel Execution:** Agents 1 (code-reviewer) and 2 (security-auditor) can be run **in parallel** for faster results, as they are independent of each other. Agent 3 (test-automator) should run after reviewing findings from agents 1 and 2.

**Example parallel invocation in Claude Code:**
```
Please run the code-reviewer and security-auditor agents in parallel to assess the codebase for the v1.6.0 release.
```

#### 1. Code Quality Review

**Agent:** `code-reviewer` (`.claude/agents/code-reviewer.md`)

**How to invoke:**
- In Claude Code, type: "Run the code-reviewer agent"
- Or: Use Task tool with `subagent_type="code-reviewer"`

**Output:** `.devdocs/reports/CODE_REVIEW.md` (will be completely replaced)

**What the agent does:**
1. Deletes existing `.devdocs/reports/CODE_REVIEW.md` if present
2. Performs comprehensive code quality review of current codebase
3. Generates fresh report with findings specific to this version
4. Saves new report to `.devdocs/reports/CODE_REVIEW.md`

**What you do:**
1. Review the generated report for code quality issues
2. **Fix all CRITICAL issues** (marked with severity ratings)
3. **Strongly consider** fixing HIGH priority issues
4. Address MEDIUM/LOW issues if time permits
5. Commit fixes: `git commit -m "fix: Address code review findings for vX.X.X release"`

#### 2. Security Audit

**Agent:** `security-auditor` (`.claude/agents/security-auditor.md`)

**How to invoke:**
- In Claude Code, type: "Run the security-auditor agent"
- Or: Use Task tool with `subagent_type="security-auditor"`

**Output:** `.devdocs/reports/SECURITY_AUDIT.md` (will be completely replaced)

**What the agent does:**
1. Deletes existing `.devdocs/reports/SECURITY_AUDIT.md` if present
2. Performs comprehensive security audit of current codebase
3. Generates fresh report with findings specific to this version
4. Saves new report to `.devdocs/reports/SECURITY_AUDIT.md`

**What you do:**
1. Review security findings in the report
2. **Fix ALL security vulnerabilities** (no exceptions for releases)
3. Update dependencies if vulnerabilities found: `npm audit fix`
4. If `npm audit` shows critical issues, resolve before proceeding
5. Commit fixes: `git commit -m "security: Address security audit findings for vX.X.X release"`

---

### ⚠️ IMPORTANT: Review and Fix Findings Before Testing

**Before proceeding to the test-automator agent**, you must review and address findings from the code review and security audit reports. This ensures that new tests validate corrected code, not broken code.

#### Step-by-Step Fix Process

1. **Open Both Reports:**
   - `.devdocs/reports/CODE_REVIEW.md`
   - `.devdocs/reports/SECURITY_AUDIT.md`

2. **Prioritize Fixes:**
   - **CRITICAL/HIGH:** Fix ALL of these (mandatory for release)
   - **MEDIUM:** Fix within reason (recommended, use judgment)
   - **LOW:** Optional (nice-to-have, can defer to future releases)

3. **Track Your Progress:**
   - Use the reports as your checklist
   - Mark issues as completed in the report files (add ✅ or comments)
   - Or create a separate tracking issue/checklist

4. **Fix Issues Systematically:**
   - Address one severity level at a time (CRITICAL → HIGH → MEDIUM → LOW)
   - Test each fix as you go
   - Run `npm run build` and `npm test` frequently to catch regressions

5. **Commit Fixes:**
   ```bash
   # After fixing critical/high issues from code review
   git add .
   git commit -m "fix: Address code review findings for vX.X.X release

   - Fixed issue #1 (CRITICAL): Description
   - Fixed issue #2 (HIGH): Description
   - Fixed issue #3 (HIGH): Description

   See .devdocs/reports/CODE_REVIEW.md for details."

   # After fixing critical/high security issues
   git add .
   git commit -m "security: Address security audit findings for vX.X.X release

   - Fixed vulnerability #1 (CRITICAL): Description
   - Fixed vulnerability #2 (HIGH): Description

   See .devdocs/reports/SECURITY_AUDIT.md for details."
   ```

6. **Verify All Fixes:**
   ```bash
   npm run build  # Must succeed
   npm test       # Offline gate (unit + integration) must pass
   npm audit --omit=dev --audit-level=high  # The gate the publish workflow enforces
   ```

**Why This Order Matters:**
- The test-automator will create tests for your **current** code state
- If you fix issues **after** test creation, you may need to regenerate tests
- Fixing first ensures tests validate the corrected implementation

**Example Tracking in Reports:**

You can mark completed fixes directly in the generated reports:

```markdown
### 1.1 Type Coercion Vulnerability ✅ COMPLETED (2025-11-09)
**Severity:** CRITICAL
**Status:** Fixed in commit abc123f

[Original finding details...]
```

Once all CRITICAL and HIGH issues are addressed (and MEDIUM issues within reason), proceed to the test-automator.

---

#### 3. Test Suite Enhancement

**Agent:** `test-automator` (`.claude/agents/test-automator.md`)

**How to invoke:**
- In Claude Code, type: "Run the test-automator agent"
- Or: Use Task tool with `subagent_type="test-automator"`

**Output:** Updated test files + recommendations

**What to do:**
1. Review test coverage gaps and recommendations
2. Implement critical test additions (especially for new features)
3. Apply recommended test improvements
4. Run the offline gate: `npm test` (and `npm run test:live` if the change touches an upstream call)
5. Verify coverage: `npm run test:coverage`
6. Commit changes: `git commit -m "test: Enhance test coverage for vX.X.X release"`

### Verification Steps

After completing all three agents and their fixes:

```bash
# 1. Ensure all changes are committed
git status  # Should be clean

# 2. Run full build
npm run build  # Must succeed with 0 errors

# 3. Run the offline gate, then the live tests once
npm test  # Unit + integration, offline; must pass
npm run test:live  # Real upstreams; triage any failure, do not re-run to get green

# 4. Check for vulnerabilities
npm audit --omit=dev --audit-level=high  # The gate the publish workflow enforces; must exit 0

# 5. Verify test coverage (optional but recommended)
npm run test:coverage  # Check coverage metrics
```

### When to Skip

You may skip this workflow if:
- This is a hotfix release addressing an urgent bug
- No code changes since last review (documentation-only releases)
- Last review was < 7 days ago and no significant changes made

**In all other cases, run the full workflow.**

### Common Issues

**Problem:** Agent outputs are outdated
- **Solution:** Delete old reports in `.devdocs/reports/` and re-run agents

**Problem:** Too many findings to address
- **Solution:** Focus on CRITICAL/HIGH severity issues first. Create GitHub issues for MEDIUM/LOW items to address post-release.

**Problem:** Tests fail after implementing fixes
- **Solution:** This is expected! Fix the test failures or adjust the fixes. Never proceed with failing tests.

**Problem:** Agent not available in Claude Code
- **Solution:** Verify agents exist in `.claude/agents/`. If missing, skip automated review but manually review code, security, and tests before release.

---

**✅ Checkpoint:** Once all fixes are committed and verification passes, proceed to documentation updates.

---

## Pre-Release Documentation Update

**⚠️ IMPORTANT: Update documentation BEFORE bumping version numbers**

Keeping documentation synchronized with code changes ensures users always have accurate information. This workflow updates all documentation files to reflect the current state and prepares them for the new release.

**Time estimate:** 30-45 minutes (or use Claude Code automation: 10-15 minutes)

### Documentation Maintenance System

This project uses a comprehensive documentation maintenance system with:
- **Automated scripts** for version consistency checking
- **Pre-written Claude Code prompts** for AI-assisted updates
- **Detailed checklists** for manual updates

**Full Documentation:** See [.devdocs/reference/DOCUMENTATION_MAINTENANCE.md](../../.devdocs/reference/DOCUMENTATION_MAINTENANCE.md) for complete guide.

### Quick Documentation Update Workflow

#### Option A: Automated (Recommended - Fastest)

Use Claude Code to automate most documentation updates:

**Prompt for Claude Code:**
```
I'm preparing to release version X.Y.Z of the Weather MCP Server. Please help me update all documentation according to the Version Update Checklist in .devdocs/reference/DOCUMENTATION_MAINTENANCE.md.

Current state:
- package.json version: [current version]
- New version: X.Y.Z
- Release date: [YYYY-MM-DD]
- Test count: [run scripts/lib/collect-test-count.sh]

Please:
1. Update CHANGELOG.md with new version entry (move from [Unreleased] if exists)
2. Update README.md test counts and remove outdated version references
3. Update CLAUDE.md version, test count, and last updated date
4. Update docs/README.md version and test count
5. Add a row to the map in docs/ARCHITECTURE.md for each new file under src/
6. Run ./scripts/check-doc-versions.sh and fix any errors
7. Provide a summary of all changes made

After completing, I'll review and commit the changes.
```

**See section "Claude Code Automation" in DOCUMENTATION_MAINTENANCE.md for 7 additional automation workflows.**

#### Option B: Manual Update (Full Control)

Follow the comprehensive checklist in DOCUMENTATION_MAINTENANCE.md:

**Step 1: Run Version Check**
```bash
# Check current documentation consistency
./scripts/check-doc-versions.sh
```

This will identify all version mismatches and issues.

**Step 2: Update Core Documentation**

1. **CHANGELOG.md** (5-10 minutes)
   - Add new version section at top
   - Move items from `[Unreleased]` section if present
   - Update test count in release notes
   - Add links section at bottom
   - See DOCUMENTATION_MAINTENANCE.md Step 2 for details

2. **README.md** (5-10 minutes)
   - Update test count (search for "tests")
   - Remove outdated version references ("NEW in vX.Y.Z" for old versions)
   - Update feature descriptions if changed
   - Verify all documentation links still exist
   - See DOCUMENTATION_MAINTENANCE.md Step 3 for details

3. **CLAUDE.md** (5 minutes)
   - Update version (line ~10)
   - Update test count (line ~375)
   - Add a row to the map in `docs/ARCHITECTURE.md` for each new file under `src/`
   - Update "Last Updated" date (line ~398)
   - See DOCUMENTATION_MAINTENANCE.md Step 4 for details

4. **docs/README.md** (2 minutes)
   - Update "Current Version" (line ~59)
   - Update "Test Coverage" (line ~61)
   - See DOCUMENTATION_MAINTENANCE.md Step 5 for details

5. **SECURITY.md** (2 minutes)
   - No version table to update: it names the latest release only
   - Update the text if a release changes what leaves the machine

**Step 3: Update Quality Documentation (if needed)**

**For Major Releases or Significant Changes:**

6. **TEST_COVERAGE_REPORT_V{X.Y}.md** (15-20 minutes)
   - Run `npm run test:coverage`
   - Create new report file
   - Document test counts, coverage percentages
   - List new tests added since last report
   - See DOCUMENTATION_MAINTENANCE.md Step 7 for details

7. **CODE_REVIEW.md** (30-60 minutes if doing manually)
   - Update version references
   - Re-assess code quality
   - Update test counts
   - Note improvements/regressions
   - See DOCUMENTATION_MAINTENANCE.md Step 8 for details
   - **Recommended:** Use Claude Code automation workflow instead

8. **SECURITY_AUDIT.md** (30-60 minutes if doing manually)
   - Run `npm audit`
   - Re-assess security posture
   - Update vulnerability count
   - Document security improvements
   - See DOCUMENTATION_MAINTENANCE.md Step 10 for details
   - **Recommended:** Use Claude Code automation workflow instead

**Step 4: Verify Updates**
```bash
# Re-run version check - should pass with 0 errors
./scripts/check-doc-versions.sh

# Verify test count matches (collects every declared test, live included; runs none)
scripts/lib/collect-test-count.sh

# Check for broken links
grep -oE '\[.*\]\(\./[^)]+\.md\)' README.md | while read link; do
  filepath=$(echo "$link" | sed -E 's/.*\(([^)]+)\).*/\1/' | sed 's/^.\///')
  [ ! -f "$filepath" ] && echo "Broken: $filepath"
done
```

**Step 5: Commit Documentation Updates**
```bash
git add CHANGELOG.md README.md CLAUDE.md docs/ SECURITY.md
git commit -m "docs: update documentation for vX.Y.Z release

- Update version numbers across all documentation
- Update test counts (XXX tests)
- Update CHANGELOG with vX.Y.Z release notes
- Update CODE_REVIEW.md and SECURITY_AUDIT.md (if applicable)

See .devdocs/reference/DOCUMENTATION_MAINTENANCE.md for full checklist."

git push origin main
```

### When to Skip Documentation Updates

You may skip full documentation workflow if:
- This is a hotfix release (patch version only)
- Documentation-only release (no code changes)
- Last update was < 7 days ago with no changes

**In all other cases, follow the full workflow.**

### Troubleshooting

**Problem:** Version check fails with errors
- **Solution:** Review output, fix each error manually, re-run check

**Problem:** Test count doesn't match README
- **Solution:** Run `scripts/lib/collect-test-count.sh`, then `node scripts/lib/derived-facts.mjs write-sites <count>`

**Problem:** CHANGELOG has unreleased version entry
- **Solution:** Ensure package.json version matches, or move entry to [Unreleased]

**Problem:** Documentation changes are overwhelming
- **Solution:** Use Claude Code automation (Option A) to handle routine updates

### Reference Documentation

- **Complete Guide:** [.devdocs/reference/DOCUMENTATION_MAINTENANCE.md](../../.devdocs/reference/DOCUMENTATION_MAINTENANCE.md)
- **Automation Scripts:** `scripts/check-doc-versions.sh`, `scripts/update-docs-for-release.sh`

---

**✅ Checkpoint:** Once all documentation is updated and committed, proceed to Step 0 (version bumping).

---

## Step 0: Update Version Numbers (After Documentation Updates!)

**CRITICAL:** Before any publishing steps, update versions in BOTH files to match.

### 0.1 Update package.json

```bash
# Edit package.json manually or use npm version
# For manual editing:
vim package.json  # Change "version": "0.3.0" → "0.4.0"

# Or use npm version command (auto-commits and tags):
npm version minor  # 0.3.0 → 0.4.0
npm version patch  # 0.3.0 → 0.3.1
```

### 0.2 Update server.json

Update **both** version and description (if needed):

```json
{
  "$schema": "https://static.modelcontextprotocol.io/schemas/2025-10-17/server.schema.json",
  "name": "io.github.dgahagan/weather-mcp",
  "title": "Weather Data MCP Server",
  "description": "Global weather forecasts, location search, current conditions & historical data (1940-present).",
  "version": "0.4.0",  // ← Update this
  "packages": [
    {
      "registryType": "npm",
      "identifier": "@dangahagan/weather-mcp",
      "version": "0.4.0",  // ← Update this too
      "transport": {
        "type": "stdio"
      }
    }
  ],
  "homepage": "https://github.com/weather-mcp/weather-mcp",
  "license": "MIT",
  "categories": ["data", "utilities"],
  "keywords": ["weather", "forecast", "noaa", "open-meteo"]
}
```

**Important:** Description must be ≤100 characters or MCP registry publishing will fail.

### 0.3 Commit Version Updates

```bash
git add package.json server.json
git commit -m "chore: bump version to 0.4.0 for release"
git push origin main
```

---

## Step 1: Build and Test

Before publishing, ensure everything builds correctly.

### 1.1 Build the Project

```bash
npm run build
```

This should complete without errors.

### 1.2 Run Tests

```bash
npm test           # Offline gate (unit + integration)
npm run test:live  # Live upstreams, once, by hand
```

The offline gate must pass before publishing. A live failure is triaged by a human, not gated.

### 1.3 Dry Run (Preview Package Contents)

```bash
npm pack --dry-run
```

Expected output should include:
- `dist/` directory (all compiled TypeScript)
- `README.md`
- `LICENSE`
- `package.json`

Verify:
- ✅ No unexpected files (like `.env`, `node_modules/`, test files)
- ✅ All necessary files are included
- ✅ Package size is reasonable (should be ~60-70 KB)

---

## Step 2: Publish to npm

### 2.1 Push the tag

Pushing the `vX.Y.Z` tag starts `.github/workflows/publish.yml`, which tests, packs, smokes and publishes the package with provenance (Quick Start, step 7). Do not run `npm publish` by hand: a package published that way has no provenance and has not passed the checks of the workflow.

### 2.2 Watch the run

```bash
gh run list --workflow publish.yml --limit 1
gh run watch RUN_ID --exit-status
```

### 2.3 Verify Publication

```bash
# Check the published version
npm view @dangahagan/weather-mcp version

# Check all published versions
npm view @dangahagan/weather-mcp versions

# Check dist-tags (should show latest)
npm view @dangahagan/weather-mcp dist-tags

# Test installation
npx @dangahagan/weather-mcp@latest
```

You should see your new version as `latest`.

---

## Step 3: Create GitHub Release

You can create a GitHub release using either the CLI (faster) or web UI.

### Option A: GitHub CLI (Recommended)

```bash
gh release create v0.4.0 \
  --title "v0.4.0 - Your Release Title" \
  --notes-file release-notes.md

# Or inline notes:
gh release create v0.4.0 \
  --title "v0.4.0 - Your Release Title" \
  --notes "## Release notes here..."
```

**Pro tip:** Save your release notes to a file first, then reference it with `--notes-file`.

### Option B: GitHub Web UI

1. Go to https://github.com/weather-mcp/weather-mcp/releases
2. Click **"Draft a new release"**
3. Click **"Choose a tag"**
   - If tag exists: select `v0.4.0`
   - If not: type `v0.4.0` and click "Create new tag: v0.4.0 on publish"
4. Release title: `v0.4.0 - Your Release Title`
5. Description: Use the template below
6. Click **"Publish release"**

### 3.1 Release Notes Template

Use this template and adapt for your release:

````markdown
## Weather MCP Server v0.4.0

Brief description of what this release adds/changes.

### 🌟 New Features

- **Feature name** - Description of feature
- **Another feature** - Description

### 🚀 Enhancements

- Enhancement 1
- Enhancement 2

### 🐛 Bug Fixes

- Fix 1 - Description
- Fix 2 - Description

### 📦 Installation

```bash
# Via npm (recommended)
npm install -g @dangahagan/weather-mcp

# Via npx (no installation)
npx @dangahagan/weather-mcp
```

### 🔧 Usage

Add to your MCP client configuration:

**Claude Code** (`~/.config/claude-code/mcp_settings.json`):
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

**Claude Desktop** (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`):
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

See [CLIENT_SETUP.md](https://github.com/weather-mcp/weather-mcp/blob/main/docs/CLIENT_SETUP.md) for all supported clients.

### 📊 Technical Details

- **Package**: [@dangahagan/weather-mcp](https://www.npmjs.com/package/@dangahagan/weather-mcp)
- **Tests**: XXX tests passing
- **Node.js**: 22.7.0 or newer required
- **No API keys required**

### 📚 Documentation

- [README.md](https://github.com/weather-mcp/weather-mcp#readme)
- [CHANGELOG.md](https://github.com/weather-mcp/weather-mcp/blob/main/docs/releases/CHANGELOG.md)
- Full release notes in CHANGELOG

### 🙏 Contributing

Contributions welcome! Please submit issues or pull requests.

### 📄 License

MIT License - see [LICENSE](https://github.com/weather-mcp/weather-mcp/blob/main/LICENSE)
````

---

### 3.2 The Claude Desktop bundle

Publishing the GitHub release starts `.github/workflows/bundle.yml`. Nothing else watches this file, so check it by hand.

What the workflow does. It has two jobs. The `build` job checks out the release's tag with read access only. It installs dependencies, builds, runs `./scripts/pack-mcpb.sh --tag "$TAG"` and then `./scripts/smoke-mcpb.sh` on the file. The pack step refuses when the tag is not `v` plus the version in `package.json`. The `attach` job downloads the file and runs `gh release upload` with `--clobber`, and nothing else. It is the only job that can write to the repository. The `publish.yml` workflow is separate and is not involved.

A failed build or smoke changes nothing: npm and the release stay as they were, and no file is attached. Until a run succeeds, the download link in the README answers 404 for a new release.

Check the result:

```bash
gh release view vX.Y.Z --json assets
# download the file, then run the smoke on it from a checkout:
./scripts/smoke-mcpb.sh weather-mcp.mcpb
```

To re-run, either re-run the failed job in the Actions tab (the built file is kept 7 days) or start a new run:

```bash
gh workflow run bundle.yml -f tag=vX.Y.Z
```

A re-run replaces the asset with a new build of the same tag. A failed attach on a re-run can leave the asset missing, because `--clobber` deletes the old file first. Check with `gh release view`, then re-run the failed job or dispatch again. A dispatch works only for a tag whose tree has `scripts/pack-mcpb.sh`; for an older tag it fails at the pack step.

The workflow file used is the one at the released tag, so the first release that holds `bundle.yml` is also its first real run. The file is not signed. `ci.yml` also packs and smokes the bundle on Node 22 and 24 for every change, so a break shows before a release.

### 3.3 The container image

Pushing the `vX.Y.Z` tag also starts two jobs in `publish.yml`, after the npm job succeeds: `image` and `attest-image`.

What they do. `image` builds the amd64 image, runs `./scripts/smoke-image.sh` on it, then logs in to ghcr.io and pushes `ghcr.io/weather-mcp/weather-mcp` for `linux/amd64` and `linux/arm64`. The tags are the version without `v` (`X.Y.Z`), and `latest` only when no higher plain release tag exists, so a re-run of an old release does not move `latest` back. It builds arm64 but does not start it: `ci.yml` starts both platforms on every change. `attest-image` signs the pushed digest with build provenance, and does nothing else. The two jobs are separate on purpose: npm trusts the `publish.yml` file, so an identity token in any job there is a right to publish to npm. Keep the token out of `image`.

A failure leaves npm published. Re-run only the failed job, never the whole workflow. A re-run of `image` pushes a new build, so the version tag can then point to a new digest, and the old attestation does not cover it. Re-run `attest-image` after it.

Only one `image` job runs at a time, so that two releases cannot set `latest` in the wrong order. GitHub keeps one more waiting. If a third release arrives in that time, the waiting job is cancelled and its version has no image: re-run that job.

The BuildKit builder image in `publish.yml` is pinned by digest. Dependabot does not move that pin. When you raise the Buildx action, raise the builder with it.

A new package can start private. If the pull below fails, the owner makes it public in the package's settings on GitHub. That step cannot be undone.

Check the result, from a machine that is not signed in to ghcr.io:

```bash
docker pull ghcr.io/weather-mcp/weather-mcp:X.Y.Z
docker buildx imagetools inspect ghcr.io/weather-mcp/weather-mcp:X.Y.Z    # both platforms listed
docker buildx imagetools inspect ghcr.io/weather-mcp/weather-mcp:latest   # same digest, when X.Y.Z is the newest release
docker inspect --format '{{json .Config.Labels}}' ghcr.io/weather-mcp/weather-mcp:X.Y.Z   # version and revision match the tag
gh attestation verify oci://ghcr.io/weather-mcp/weather-mcp:X.Y.Z --repo weather-mcp/weather-mcp
./scripts/smoke-image.sh ghcr.io/weather-mcp/weather-mcp:X.Y.Z            # from a checkout
```

These commands have not been run against a published image. The first release that holds these jobs is their first real run. Nothing local tests the login, the push or the signing.

### 3.4 What the workflows must keep

Read this before you change a file in `.github/workflows/`.

- **Audit gate:** `npm audit --omit=dev --audit-level=high`, in `publish.yml` and in `prepublishOnly`, with no bypass.
- **CI legs:** the gate runs on Node 22, 24 and 26. `./scripts/smoke-tarball.sh` runs in CI and in `publish.yml` before the publish, and `publish.yml` publishes the tarball it smoked. `./scripts/pack-mcpb.sh` and `./scripts/smoke-mcpb.sh` run in CI on Node 22 and 24, and in `bundle.yml` before it attaches the file. `./scripts/smoke-image.sh IMAGE` runs in the `image` job of `ci.yml` on amd64 and arm64, and of `publish.yml` on amd64 before the push.
- **Pins:** actions by SHA, npm by exact version. The npm pin is the same in `ci.yml`, `publish.yml`, `bundle.yml` and `source-health.yml`, so all four move together. The builder image is pinned by digest, and Dependabot does not move it.
- **Identity tokens:** a token in any `publish.yml` job is a right to publish to npm, so only `attest-image` and `publish-npm` hold one. `publish-npm` has no checkout and runs no build.
- **`source-health.yml`** is scheduled four times an hour on `main` and checks the weather sources that are due. It holds only `contents: read` and `actions: read`, publishes nothing, and writes only its own history artifact. No push or pull request starts it.

---

## Step 4: Git Tag Workflow

Choose the workflow that best fits your process.

### Option A: Tag After Version Update (Recommended)

This is the cleanest approach - update versions, commit, then tag.

```bash
# 1. Update versions in package.json and server.json
vim package.json server.json

# 2. Commit version updates
git add package.json server.json
git commit -m "chore: bump version to 0.4.0"

# 3. Create annotated tag
git tag -a v0.4.0 -m "Release v0.4.0: Your release title"

# 4. Push everything
git push origin main --tags
```

### Option B: Tag Before Version Update

If you already created a tag from the previous commit:

```bash
# 1. Create tag first (from current commit)
git tag -a v0.4.0 -m "Release v0.4.0"
git push origin v0.4.0

# 2. Update version files
vim package.json server.json

# 3. Commit and push version updates
git add package.json server.json
git commit -m "chore: bump version to 0.4.0 for release"
git push origin main
```

**Note:** With this approach, the tag points to the commit *before* the version update, which is fine but less clean.

### Option C: Using npm version (Auto-tags)

```bash
# Update version AND create git tag automatically
npm version minor  # 0.3.0 → 0.4.0 (also creates v0.4.0 tag)

# Still need to update server.json manually
vim server.json

# Commit server.json
git add server.json
git commit -m "chore: update server.json to 0.4.0"

# Push with tags
git push origin main --tags
```

---

## Step 5: Update Official MCP Registry

The Official MCP Registry (https://registry.modelcontextprotocol.io) is the primary directory for MCP servers.

### 5.1 Prerequisites

1. ✅ **server.json** exists and is updated (done in Step 0)
2. ✅ **mcp-publisher** binary in project root
3. ✅ **GitHub authentication** (you'll need to authorize)

### 5.2 Install mcp-publisher (One-time Setup)

If you don't have the `mcp-publisher` binary:

**Option 1: Homebrew (macOS/Linux)**
```bash
brew install mcp-publisher
```

**Option 2: Download Binary**
Download from https://github.com/modelcontextprotocol/registry/releases

**Option 3: Build from Source**
```bash
git clone https://github.com/modelcontextprotocol/registry.git
cd registry
make publisher
# Binary will be in ./bin/mcp-publisher
cp ./bin/mcp-publisher /path/to/weather-mcp/
```

For this project, the `mcp-publisher` binary is already in the project root.

### 5.3 Authenticate with GitHub (ALWAYS DO THIS FIRST)

**⚠️ IMPORTANT:** Authentication tokens expire frequently (often between releases). **ALWAYS login first** before attempting to publish to avoid authentication errors.

**Recommended Workflow:**
```bash
# Step 1: Login first (ALWAYS)
./mcp-publisher login github

# Step 2: Then publish immediately after successful login
./mcp-publisher publish
```

**Authentication Process:**

```bash
# Using local binary
./mcp-publisher login github

# Using installed binary (if installed globally)
mcp-publisher login github
```

This will:
1. Display a GitHub device code (e.g., `CE98-5582`)
2. Prompt you to visit https://github.com/login/device
3. Ask you to enter the code and authorize the application
4. Save authentication credentials locally
5. Display "✓ Successfully logged in"

**Note:** Keep your terminal window open during this process.

**Why login first?** Authentication tokens expire between releases (days/weeks), and attempting to publish with an expired token will fail with:
```
Error: publish failed: server returned status 401: {"title":"Unauthorized","status":401,"detail":"Invalid or expired Registry JWT token"}
```

By logging in first, you avoid this error and save time.

### 5.4 Publish to Registry

```bash
# Make sure server.json is committed and pushed (should be done in Step 0)
git status  # Verify clean working tree

# IMPORTANT: Login first (tokens expire frequently)
./mcp-publisher login github

# Then publish to registry
./mcp-publisher publish
```

Expected output:
```
Publishing to https://registry.modelcontextprotocol.io...
✓ Successfully published
✓ Server io.github.dgahagan/weather-mcp version 0.4.0
```

### 5.5 Verify Publication

Check the registry to confirm your update:

```bash
# Via curl (with pretty printing)
curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dgahagan/weather-mcp" | python3 -m json.tool

# Or just check for your version
curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dgahagan/weather-mcp" | grep -A 2 "\"version\": \"0.4.0\""

# Via browser
# Visit: https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dgahagan/weather-mcp
```

Look for:
- ✅ Your new version (`"version": "0.4.0"`)
- ✅ `"isLatest": true` on your version
- ✅ Updated description (if you changed it)

### 5.6 Common Issues

**Error: "Invalid or expired Registry JWT token"**
```
Error: publish failed: server returned status 401: {"title":"Unauthorized","status":401,"detail":"Invalid or expired Registry JWT token"}
```
**Solution:** Re-authenticate with `./mcp-publisher login github`

**Error: "validation failed - description length"**
```
Error: validation failed: description must be ≤100 characters
```
**Solution:**
- Edit `server.json` and shorten the description
- Commit and push the change
- Run `./mcp-publisher publish` again

**Error: "authentication required"**
```
Error: authentication required for namespace io.github.dgahagan
```
**Solution:**
- Run `./mcp-publisher login github`
- Ensure your GitHub account matches the namespace (`dgahagan` must own `io.github.dgahagan`)

**Error: "version already exists"**
```
Error: version 0.4.0 already published for io.github.dgahagan/weather-mcp
```
**Solution:**
- Each version can only be published once
- Increment to next version (e.g., 0.4.0 → 0.4.1)
- Update both `package.json` and `server.json`
- Republish

---

## Version Numbering (Semantic Versioning)

Follow semantic versioning (semver): **MAJOR.MINOR.PATCH**

### When to Increment

- **MAJOR** (e.g., 1.0.0 → 2.0.0): Breaking changes
  - Renamed tools
  - Removed functionality
  - Changed parameter types
  - Incompatible API changes

- **MINOR** (e.g., 0.3.0 → 0.4.0): New features, backward compatible
  - New tools added
  - New parameters (optional)
  - New functionality

- **PATCH** (e.g., 0.3.0 → 0.3.1): Bug fixes, backward compatible
  - Bug fixes
  - Performance improvements
  - Documentation updates
  - Internal refactoring

### Examples

- `0.3.0` → `0.3.1`: Fixed caching bug
- `0.3.1` → `0.4.0`: Added `search_location` tool (new feature)
- `0.4.0` → `1.0.0`: Renamed all tools, removed deprecated parameters (breaking)

### Pre-1.0.0 Versioning

Before version 1.0.0, breaking changes can happen in MINOR versions:
- `0.3.0` → `0.4.0` could include breaking changes
- This is acceptable for pre-release software
- Once at 1.0.0, follow strict semver

---

## Post-Release Verification

After publishing, verify everything works:

### Test Installation

```bash
# Test global installation
npm install -g @dangahagan/weather-mcp@latest
weather-mcp --version

# Test npx (no installation)
npx @dangahagan/weather-mcp@latest
```

### Test with MCP Client

1. Update your `mcp_settings.json`:
```json
{
  "mcpServers": {
    "weather": {
      "command": "npx",
      "args": ["-y", "@dangahagan/weather-mcp@latest"]
    }
  }
}
```

2. Restart Claude Code or your MCP client

3. Test a query:
   - "What's the weather in Paris?"
   - "Get the forecast for Tokyo"
   - "Search for London coordinates"

### Verify Documentation Consistency

**Run final documentation check:**
```bash
# Verify all documentation is consistent with published version
./scripts/check-doc-versions.sh

# Should pass with 0 errors
# ✅ All documentation checks passed!
```

**Check published documentation:**
1. Visit https://github.com/weather-mcp/weather-mcp/blob/main/README.md
2. Verify version badges show correct version (if present)
3. Verify test counts are accurate (44,552 tests)
4. Verify all documentation links work
5. Check CHANGELOG.md shows new release at top

**If errors found:**
- Fix immediately with hotfix documentation PR
- Update live documentation on GitHub
- Re-run `./scripts/check-doc-versions.sh` to verify

### Monitor

After release, monitor:

1. **npm downloads** - `npm view @dangahagan/weather-mcp`
2. **GitHub issues** - Check for bug reports
3. **MCP Registry** - Verify listing appears correctly
4. **User feedback** - Discord, GitHub discussions, etc.
5. **Documentation accuracy** - Watch for user confusion about features/versions

---

## Automation

`publish.yml` publishes to npm and pushes the container image when a tag is pushed, and `bundle.yml` attaches the Claude Desktop file when the GitHub release is published. Only the MCP registry step is manual ([Step 5](#step-5-update-official-mcp-registry)).

---

## Troubleshooting

### npm publish fails

**Problem:** `npm ERR! 403 Forbidden`
Check the trusted publisher on npmjs.com (package Settings → Trusted Publisher): repository `weather-mcp/weather-mcp`, workflow `publish.yml`. The workflow uses no token.

**Problem:** `npm ERR! Package already exists`
```bash
# Solution: Increment version
# Edit package.json, bump version, try again
```

### GitHub release creation fails

**Problem:** Tag already exists
```bash
# Solution: Use existing tag or delete and recreate
git tag -d v0.4.0  # Delete local tag
git push origin :refs/tags/v0.4.0  # Delete remote tag
git tag -a v0.4.0 -m "Release v0.4.0"
git push origin v0.4.0
```

### MCP Registry publish fails

See section 5.6 "Common Issues" above for detailed solutions.

---

## Getting Help

**Publishing:**
- **npm docs**: https://docs.npmjs.com/
- **MCP docs**: https://modelcontextprotocol.io/
- **MCP Registry**: https://github.com/modelcontextprotocol/registry
- **Semantic versioning**: https://semver.org/
- **GitHub CLI**: https://cli.github.com/manual/

**Documentation:**
- **Full Maintenance Guide**: [.devdocs/reference/DOCUMENTATION_MAINTENANCE.md](../../.devdocs/reference/DOCUMENTATION_MAINTENANCE.md)
- **Version Check Script**: `./scripts/check-doc-versions.sh`
- **Release Update Script**: `./scripts/update-docs-for-release.sh`

---

## Summary

The complete publishing workflow:

1. ✅ **Pre-release quality checks** - Run code-reviewer, security-auditor, and test-automator agents; fix all findings (~30-60 min)
2. ✅ **Pre-release documentation update** - Update all documentation for new version (~30-45 min, or 10-15 min with Claude Code automation)
3. ✅ Update `package.json` and `server.json` versions
4. ✅ Commit and push version updates
5. ✅ Build and test (`npm run build && npm test`), then `npm run test:live` once
6. ✅ Push the `vX.Y.Z` tag, which starts `publish.yml` (npm and the container image)
7. ✅ Create GitHub release (`gh release create` or web UI), then check that `bundle.yml` attached `weather-mcp.mcpb` ([Step 3.2](#32-the-claude-desktop-bundle))
8. ✅ Publish to MCP Registry (`./mcp-publisher login github && ./mcp-publisher publish`)
9. ✅ Verify all publications and documentation consistency (`./scripts/check-doc-versions.sh`)
10. ✅ Test installation with npx

**Time estimate:**
- First-time/major release: ~75-120 minutes (including pre-release quality + documentation workflows)
- Minor release: ~45-60 minutes (with Claude Code automation for documentation)
- Patch release: ~20-30 minutes (if minimal documentation changes needed)

**Documentation Resources:**
- **Full Guide:** [.devdocs/reference/DOCUMENTATION_MAINTENANCE.md](../../.devdocs/reference/DOCUMENTATION_MAINTENANCE.md)
- **Scripts:** `./scripts/check-doc-versions.sh`, `./scripts/update-docs-for-release.sh`

Happy publishing! 🚀
