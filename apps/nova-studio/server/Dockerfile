# ── 1) whisper.cpp (local Arabic speech-to-text, no API key) ──
FROM debian:bookworm-slim AS whisper
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends build-essential cmake git ca-certificates >/dev/null
ARG WHISPER_REF=v1.8.7
RUN git clone --depth 1 --branch ${WHISPER_REF} https://github.com/ggml-org/whisper.cpp /src \
 && cmake -S /src -B /build -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON -DGGML_NATIVE=OFF -DCMAKE_BUILD_TYPE=Release >/dev/null \
 && cmake --build /build --target whisper-cli -j"$(nproc)" >/dev/null \
 && cp /build/bin/whisper-cli /usr/local/bin/whisper-cli

# ── 2) IBM Plex Sans Arabic (SIL OFL) for burnt-in subtitles ──
FROM node:22-bookworm-slim AS fonts
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends python3-fonttools python3-brotli >/dev/null
WORKDIR /f
RUN npm pack --silent @ibm/plex-sans-arabic@1.1.0 >/dev/null && tar xzf ibm-plex-sans-arabic-1.1.0.tgz \
 && for w in Regular Medium SemiBold Bold; do python3 -c "from fontTools.ttLib import TTFont as T; f=T('package/fonts/complete/woff2/IBMPlexSansArabic-$w.woff2'); f.flavor=None; f.save('IBMPlexSansArabic-$w.ttf')"; done \
 && cp package/LICENSE.txt OFL.txt && mkdir /out && mv *.ttf OFL.txt /out/

# ── 3) TypeScript build ──
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc -p . && npm prune --omit=dev

# ── 4) runtime ──
FROM node:22-bookworm-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends ffmpeg tini fontconfig ca-certificates wget >/dev/null \
 && rm -rf /var/lib/apt/lists/*
COPY --from=whisper /usr/local/bin/whisper-cli /usr/local/bin/whisper-cli
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY --from=fonts /out ./fonts
RUN mkdir -p /usr/share/fonts/truetype/plex && cp fonts/*.ttf /usr/share/fonts/truetype/plex/ && fc-cache -f >/dev/null \
 && useradd -r -u 10001 -d /app studio && mkdir -p /data && chown studio /data
USER studio
ENV NODE_ENV=production DATA_DIR=/data PORT=8788 FONTS_DIR=/app/fonts WHISPER_BIN=/usr/local/bin/whisper-cli WHISPER_MODEL=/models/ggml-large-v3-turbo-q5_0.bin
VOLUME ["/data"]
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD wget -qO- http://127.0.0.1:8788/health || exit 1
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/server.js"]
