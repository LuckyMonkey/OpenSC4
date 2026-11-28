# Hometown → OpenGlassBox: initial headless integration

This branch is owned by LuckyMonkey and starts from OpenSC4's documented city-mode
integration (d0befea). Hometown is a separate, read-only upstream checkout:
no Hometown source or map data is included here. Review upstream licensing
before modifying or distributing it. No SimCity 4 installation, Godot or
proprietary data is required by this importer.

## First run (Linux; Node 20+, Python 3, C++17)

From a parent directory containing the three projects:

```bash
git clone -b engine/hometown-openglassbox https://github.com/LuckyMonkey/OpenSC4.git
git clone https://github.com/kylefriesmarketing/hometown.git
git clone --recursive https://github.com/Lecrapouille/OpenGlassBox.git
git -C OpenGlassBox checkout --detach fd7d918
git -C OpenGlassBox submodule update --init --recursive

cd OpenSC4
node tools/hometown_bridge.mjs --self-test

# Build the dependency following its pinned installation guide.
# This upstream default build includes the demo and may need GLFW/GLEW.
make -C ../OpenGlassBox download-external-libs
make -C ../OpenGlassBox -j2
bash tools/build_openglassbox_adapter.sh --root ../OpenGlassBox

# Bake a small East Boston scenario locally (needs Internet).
(cd ../hometown && node tools/bake.mjs --place "East Boston, Boston, Massachusetts" --radius 800 --name east-boston)

# Check the model before starting the native process.
node tools/hometown_bridge.mjs ../hometown ../hometown/worlds/east-boston.json 1 --export-only > /tmp/east-boston-city.json
node tools/hometown_bridge.mjs ../hometown ../hometown/worlds/east-boston.json 1 > /tmp/east-boston-report.json
```

Use an existing small baked world if geocoding or map downloads fail.
Record Hometown's exact commit with `git -C ../hometown rev-parse HEAD` before
benchmarking. No upstream tracked files need to be edited; the bake itself
creates local data and updates its local world index. If literal read-only
operation is required, use an existing bake in a separate local directory.
Do not publish the bake or a modified checkout until applicable terms are reviewed.

## What is implemented

- Calls the upstream World and RoadGraph modules from an explicit local path.
- Maps centered metre coordinates into padded 16 m engine coordinates, without
  rounding distinct graph nodes to the same grid cell.
- Imports building class, estimated capacity, source identifiers and street
  connectivity. Unknown buildings get no invented residential capacity.
- Emits the existing opensc4.canonical-city.v1 contract.
- Starts the existing Python/C++ JSON-lines sidecar, checks protocol/request IDs
  and acceptance, initializes city mode, steps 1–30 days, reads pollution and
  traffic, and shuts down. No fake fallback on failure.
- Reports geometry/model caveats and limits grid area to 262144 cells.

## Acceptance gate

1. Run the synthetic importer/protocol self-test under Node.
2. Run Hometown's own tests in its separate checkout.
3. Confirm export has nonempty buildings and road edges, and review omitted
   edges and bounds. Record the upstream revision and bake hash.
4. Confirm the native report contains a real backend fingerprint, successful
   city initialization, advancing ticks and traffic/layer payloads.
5. Compare two fresh runs of the same city and seed, ignoring ephemeral
   temporary paths; do not claim deterministic city replay until verified.
6. Run a 30-day case to exercise the existing tax arithmetic. Its tax bases
   and building capacities are estimates, not calibrated municipal revenue.
7. Record runtime and memory on the target machine before increasing map size.

## Known limitations and next gates

- Native execution and a real map import have not yet been verified in the
  chat environment; synthetic tests cover conversion and response checking only.
- Road segment types are approximations. One-way semantics, grade separation,
  detailed polyline curvature, speeds, lanes and transit are not guaranteed.
- Terrain and water remain geographical input, not coupled engine physics.
  Pollution emissions, utilities and upkeep lack source data; zero outputs
  are not observations. There is no calibrated population, zoning growth or
  budget model here.
- The existing sidecar city-mode save/load is incomplete. No live browser
  integration, interactive road edits, or scenario persistence is claimed.
- Initial report is batch-oriented. After the real native smoke test passes,
  add a persistent request client, authoritative command routing, explicit
  ownership for each simulated subsystem, and renderer overlays. Keep
  Hometown's original simulator as a separate baseline.
- Do not publish Hometown code or assets without appropriate permissions.

## Automated native gate

Branch workflow: `.github/workflows/hometown-native.yml`. It builds the pinned
OpenGlassBox commit `fd7d91891191ba3603723adccbba282fce74c846` on Ubuntu and runs
`node tools/hometown_native_smoke.mjs`. The fixture is invented and requires
neither Hometown nor SC4 assets. The gate checks the backend revision, exact
clock advancement, imported counts, grid shape and sum, traffic payload,
positive synthetic emissions, repeatability of reported outputs and the
expected 300-unit monthly tax on 400 capacity units at 9%.
A successful job uploads its JSON report. Workflow creation is not evidence
of a successful run; check the Actions log before marking the gate passed.

Local native smoke (after building helper):

```bash
node tools/hometown_native_smoke.mjs
```

The bridge now rejects either dimension above 1024 cells as well as total
area above 262144 cells; build helper resolves the library runtime path
absolutely. The full-city persistence and real-world import gates remain open.
