# Recipes for real programs

A vendor tells the [deposit workflow](../.github/workflows/deposit.yml) four things: in which image to
work, what to fetch first, how to build without a network, and which file comes out. The recipes below
do this for open-source programs in seven languages.

[real-programs.yml](../.github/workflows/real-programs.yml) has tried them
[on GitHub's machines](RUN). For each program it runs the workflow's own code, without the ledger: it
packs the source, builds it from the pack alone, encrypts the pack, opens it with the customer's part
and two shares, and builds it once more.

TABLE

BTCPay Server gives the same bytes in all but one of its 1,211 files. That one lists when the other
files were made. It is no problem if a program does not give the same bytes: GitHub's signature still
tells that the file that the customer runs was built from this source.

To try one on your computer, which needs Docker: `npm run real-program -- ach`

## How to write your own

- **Keep everything in the source directory.** Only this directory is packed. Anything else, such as a
  package cache in the home directory, is gone when the build starts. The recipes below have a line for
  this in each language.
- **Fetch, but do not build.** The job refuses a pack that has the program in it already. Some tools,
  such as Gradle, can only fetch while they build. Then delete what they built, as the recipe for
  Fineract does.
- **Do not ask git.** The pack has the files of the commit, but not its history. Give the build its
  version in another way, for example with `build: VERSION=${{ github.ref_name }} make`.
- **Give one file.** If the program has many, let the build put them into an archive. With the options
  of `tar` below, the same files always give the same archive.

## fineract: Java, a core banking system

[Apache Fineract](https://github.com/apache/fineract/tree/6da8a989b398cb46537e91d8fe8769655ea1810d) 1.16.0.
The line with `sed` fits the build into the memory of GitHub's machines for private repositories.

```yaml
image: eclipse-temurin:25-jdk@sha256:a3004be8af9de358fb952d3535a3c3475d16d32430b9dff29f91a6fb8f9c8677
prepare: |
  set -e
  export GRADLE_USER_HOME=/src/.gradle-home
  sed -i s/-Xmx12g/-Xmx5g/ gradle.properties
  sh ./gradlew --no-daemon --no-build-cache :fineract-provider:bootJar
  sh ./gradlew --no-daemon --offline clean
  rm .gradle-home/wrapper/dists/*/*/*.zip
build: |
  export GRADLE_USER_HOME=/src/.gradle-home
  sh ./gradlew --no-daemon --no-build-cache --offline :fineract-provider:bootJar
artifact: fineract-provider/build/libs/fineract-provider.jar
```

## btcpayserver: C#, a payment processor

[BTCPay Server](https://github.com/btcpayserver/btcpayserver/tree/afcbea155e772b75b4674f9ad6a75c1e73f697f4)

```yaml
image: mcr.microsoft.com/dotnet/sdk:10.0@sha256:75e4e163eab3277548a21815b44d3ac4aef3ecfd86150ab7543ba9074555dc2e
prepare: NUGET_PACKAGES=/src/.nuget dotnet restore BTCPayServer/BTCPayServer.csproj
build: |
  set -e
  export NUGET_PACKAGES=/src/.nuget
  dotnet publish BTCPayServer/BTCPayServer.csproj --no-restore --configuration Release --output out
  tar --sort=name --mtime=@0 --owner=0 --group=0 -cf btcpayserver.tar -C out .
artifact: btcpayserver.tar
```

## ach: Go, a server for payment files

[moov-io/ach](https://github.com/moov-io/ach/tree/69cf00f3bcca1e070b152df321e2764daf0cdc22) 1.72.0

```yaml
image: golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa
prepare: go mod vendor
build: CGO_ENABLED=0 go build -mod=vendor -trimpath -o ach-server ./cmd/server
artifact: ach-server
```

## erpnext: Python, business software

[ERPNext](https://github.com/frappe/erpnext/tree/cd8b39d3787f17594137fa5a09a24ccd09989d6a) 15.129.3

```yaml
image: python:3-slim@sha256:614f36057c9e5cc2d5e0f537d9e6986170e27bc010d05aefe969ab3e11da9f5f
prepare: pip install --target .tools flit_core
build: |
  set -e
  PYTHONPATH=.tools SOURCE_DATE_EPOCH=315532800 python -m flit_core.wheel --outdir dist .
  mv dist/*.whl erpnext.whl
artifact: erpnext.whl
```

## handover: TypeScript, the page of this repository

[Handover](https://github.com/nexbridge-xyz/handover/tree/d573282bb0c101c718bf5a72f89f53861c9e75bc)

```yaml
image: node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
prepare: npm ci --ignore-scripts
build: npm run web:build && tar --sort=name --mtime=@0 --owner=0 --group=0 -cf page.tar -C web dist
artifact: page.tar
```

## ripgrep: Rust, a search tool

[ripgrep](https://github.com/BurntSushi/ripgrep/tree/669cb4c755db20b26c3af3d923c042ae224c7496) 16.0.0

```yaml
image: rust:1-slim@sha256:bdf548b9314415469f081d13981d641e7720fb716ca288af2006993cdf8fd819
prepare: cargo vendor --locked >> .cargo/config.toml
build: cargo build --release --frozen
artifact: target/release/rg
```

## sqlite: C, a database

[SQLite](https://github.com/sqlite/sqlite/tree/c2aa8e3875907d84540af7624534e326b26b82ee) 3.51.0

```yaml
image: gcc:16@sha256:806a70e45f87f28a7b559d9344395639c3a4498dc917228cb1d098456c292fd9
build: ./configure && make sqlite3
artifact: sqlite3
```
