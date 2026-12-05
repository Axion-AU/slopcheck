FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    OPENGREP_RULES_DIR=/opt/slopcheck-rules \
    SLOPCHECK_IN_CONTAINER=1

# Core runtime dependencies and pinned Lizard (MIT)
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      tar \
      python3 \
      python3-pip \
    && pip3 install --no-cache-dir --break-system-packages lizard==1.26.1 \
    && apt-get purge -y --auto-remove python3-pip \
    && rm -rf /var/lib/apt/lists/* /root/.cache

# Pinned multi-arch scanners:
#   - Gitleaks v8.30.1 (MIT)
#   - OSV-Scanner v2.7.1 (Apache-2.0)
#   - Opengrep v2.1.0 (LGPL-2.1)
#   - Trivy v0.77.0 (Apache-2.0)
#   - Ruff 0.17.6 (MIT)
ARG TARGETARCH
RUN set -eu; \
    arch="${TARGETARCH:-}"; \
    if [ -z "$arch" ]; then \
      m="$(uname -m)"; \
      case "$m" in \
        aarch64|arm64) arch="arm64" ;; \
        *) arch="amd64" ;; \
      esac; \
    fi; \
    gl_arch="$( [ "$arch" = "arm64" ] && echo "arm64" || echo "x64" )"; \
    curl -fsSL "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_${gl_arch}.tar.gz" \
      | tar -xz -C /usr/local/bin gitleaks; \
    osv_arch="$( [ "$arch" = "arm64" ] && echo "arm64" || echo "amd64" )"; \
    curl -fsSL "https://github.com/google/osv-scanner/releases/download/v2.7.1/osv-scanner_linux_${osv_arch}" \
      -o /usr/local/bin/osv-scanner; \
    og_arch="$( [ "$arch" = "arm64" ] && echo "aarch64" || echo "x86" )"; \
    curl -fsSL "https://github.com/opengrep/opengrep/releases/download/v2.1.0/opengrep_linux_${og_arch}" \
      -o /usr/local/bin/opengrep; \
    trivy_arch="$( [ "$arch" = "arm64" ] && echo "ARM64" || echo "64bit" )"; \
    curl -fsSL "https://github.com/aquasecurity/trivy/releases/download/v0.77.0/trivy_0.77.0_Linux-${trivy_arch}.tar.gz" \
      | tar -xz -C /usr/local/bin trivy; \
    ruff_arch="$( [ "$arch" = "arm64" ] && echo "aarch64" || echo "x86_64" )"; \
    curl -fsSL "https://github.com/astral-sh/ruff/releases/download/0.17.6/ruff-${ruff_arch}-unknown-linux-musl.tar.gz" \
      | tar -xz --strip-components=1 -C /usr/local/bin "ruff-${ruff_arch}-unknown-linux-musl/ruff"; \
    chmod 0755 /usr/local/bin/gitleaks /usr/local/bin/osv-scanner /usr/local/bin/opengrep /usr/local/bin/trivy /usr/local/bin/ruff

# Pinned GitLab security-products sast-rules v2.10.2 (MIT Expat language dirs only; exclude test fixtures)
RUN set -eu; \
    mkdir -p /opt/slopcheck-rules /tmp/sast-dl; \
    curl -fsSL "https://gitlab.com/gitlab-org/security-products/sast-rules/-/archive/v2.10.2/sast-rules-v2.10.2.tar.gz" \
      | tar -xz -C /tmp/sast-dl; \
    for lang in javascript python go java c csharp scala; do \
      if [ -d "/tmp/sast-dl/sast-rules-v2.10.2/${lang}" ]; then \
        cp -R "/tmp/sast-dl/sast-rules-v2.10.2/${lang}" "/opt/slopcheck-rules/"; \
      fi; \
    done; \
    cp "/tmp/sast-dl/sast-rules-v2.10.2/LICENSE" /opt/slopcheck-rules/LICENSE; \
    find /opt/slopcheck-rules -type f ! -name '*.yml' ! -name '*.yaml' ! -name 'LICENSE' -delete; \
    rm -f /opt/slopcheck-rules/csharp/crypto/rule-CertificateValidationDisabled.yml; \
    find /opt/slopcheck-rules -type d -empty -delete; \
    rm -rf /tmp/sast-dl; \
    chmod -R a+rX /opt/slopcheck-rules

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund \
    && npm install --no-save --no-audit --no-fund typescript@5.8.3 oxlint@1.96.0 dependency-cruiser@18.9.0 \
    && rm -rf /root/.npm \
    && chmod -R a+rX /app

# Pinned multi-arch UI & Copywriting engines:
#   - Impeccable engine-v0.1.37 (Apache-2.0)
#   - Vale v3.29.0 (MIT)
RUN set -eu; \
    arch="${TARGETARCH:-}"; \
    if [ -z "$arch" ]; then \
      m="$(uname -m)"; \
      case "$m" in \
        aarch64|arm64) arch="arm64" ;; \
        *) arch="amd64" ;; \
      esac; \
    fi; \
    imp_arch="$( [ "$arch" = "arm64" ] && echo "arm64" || echo "x64" )"; \
    imp_url="https://github.com/pbakaus/impeccable/releases/download/engine-v0.1.37/impeccable-linux-${imp_arch}"; \
    curl -fsSL "$imp_url" -o /usr/local/bin/impeccable; \
    curl -fsSL "${imp_url}.sha256" -o /tmp/impeccable.sha256; \
    echo "$(cut -d' ' -f1 /tmp/impeccable.sha256)  /usr/local/bin/impeccable" | sha256sum -c -; \
    rm -f /tmp/impeccable.sha256; \
    vale_arch="$( [ "$arch" = "arm64" ] && echo "arm64" || echo "64-bit" )"; \
    curl -fsSL "https://github.com/vale-cli/vale/releases/download/v3.29.0/vale_3.29.0_Linux_${vale_arch}.tar.gz" \
      | tar -xz -C /usr/local/bin vale; \
    chmod 0755 /usr/local/bin/impeccable /usr/local/bin/vale

COPY src ./src
COPY runner ./runner
COPY scripts ./scripts
COPY test ./test
ENV SLOPCHECK_VALE_CONFIG=/opt/slopcheck-vale/.vale.ini
RUN mkdir -p /opt/slopcheck-vale \
    && cp -R /app/src/engine/vale-styles/. /opt/slopcheck-vale/ \
    && chmod -R a+rX /opt/slopcheck-vale

# Non-root unprivileged execution identity; /app stays read-only, writable scratch lives in /tmp
RUN useradd -l -u 65532 -r -s /usr/sbin/nologin sloprunner \
    && chmod -R a+rX /app/src /app/runner /app/scripts /app/test
USER 65532:65532

CMD ["node", "runner/worker.mjs"]
