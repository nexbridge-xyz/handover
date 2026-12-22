# Recipes

## handover: TypeScript, the page of this repository

[Source](https://github.com/nexbridge-xyz/handover/tree/main)

```yaml
image: node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
prepare: npm ci --ignore-scripts
build: npm run web:build && tar --sort=name --mtime=@0 --owner=0 --group=0 -cf page.tar -C web dist
artifact: page.tar
```

## ach: Go, a server for payment files

[Source](https://github.com/moov-io/ach/tree/v1.72.0)

```yaml
image: golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa
prepare: go mod vendor
build: CGO_ENABLED=0 go build -mod=vendor -trimpath -o ach-server ./cmd/server
artifact: ach-server
```

## ripgrep: Rust, a search tool

[Source](https://github.com/BurntSushi/ripgrep/tree/16.0.0)

```yaml
image: rust:1-slim@sha256:bdf548b9314415469f081d13981d641e7720fb716ca288af2006993cdf8fd819
prepare: cargo vendor --locked >> .cargo/config.toml
build: cargo build --release --frozen
artifact: target/release/rg
```

## sqlite: C, a database

[Source](https://github.com/sqlite/sqlite/tree/version-3.51.0)

```yaml
image: gcc:16@sha256:806a70e45f87f28a7b559d9344395639c3a4498dc917228cb1d098456c292fd9
build: ./configure && make sqlite3
artifact: sqlite3
```

## btcpayserver: C#, a payment processor

[Source](https://github.com/btcpayserver/btcpayserver/tree/master)

```yaml
image: mcr.microsoft.com/dotnet/sdk:10.0@sha256:75e4e163eab3277548a21815b44d3ac4aef3ecfd86150ab7543ba9074555dc2e
prepare: |
  set -e
  cat global.json Build/Common.csproj || true
  export NUGET_PACKAGES=/src/.nuget
  dotnet restore BTCPayServer/BTCPayServer.csproj
build: |
  set -e
  export NUGET_PACKAGES=/src/.nuget
  dotnet publish BTCPayServer/BTCPayServer.csproj --no-restore --configuration Release --output out
  tar --sort=name --mtime=@0 --owner=0 --group=0 -cf btcpayserver.tar -C out .
artifact: btcpayserver.tar
```

## erpnext: Python, business software

[Source](https://github.com/frappe/erpnext/tree/version-15)

```yaml
image: python:3-slim@sha256:614f36057c9e5cc2d5e0f537d9e6986170e27bc010d05aefe969ab3e11da9f5f
prepare: grep -A3 build-system pyproject.toml; pip install --target .tools flit_core
build: PYTHONPATH=.tools SOURCE_DATE_EPOCH=1700000000 python -m flit_core.wheel --outdir dist . && mv dist/*.whl erpnext.whl
artifact: erpnext.whl
```

## fineract: Java, a core banking system

[Source](https://github.com/apache/fineract/tree/1.16.0)

```yaml
image: eclipse-temurin:25-jdk@sha256:a3004be8af9de358fb952d3535a3c3475d16d32430b9dff29f91a6fb8f9c8677
prepare: |
  set -e
  export GRADLE_USER_HOME=/src/.gradle-home
  sed -i s/-Xmx12g/-Xmx5g/ gradle.properties
  sh ./gradlew --no-daemon --no-build-cache :fineract-provider:bootJar
  sh ./gradlew --no-daemon --offline clean
  du -sh .gradle-home/* .gradle-home/caches/* | sort -h | tail -20
  rm -rf .gradle .gradle-home/daemon .gradle-home/wrapper/dists/*/*/*.zip
build: GRADLE_USER_HOME=/src/.gradle-home sh ./gradlew --no-daemon --no-build-cache --offline :fineract-provider:bootJar
artifact: fineract-provider/build/libs/fineract-provider.jar
```
