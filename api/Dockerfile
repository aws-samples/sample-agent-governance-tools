# Build and run on the same maintained Amazon Linux 2023 Python base.
ARG AL2023_RELEASE=2023.12.20261112
FROM ghcr.io/astral-sh/uv:0.13.6@sha256:af22a52f5eafef3d78e551599d405c02df61919d18028f0cea8eda93bc9986d0 AS uv
FROM public.ecr.aws/lambda/python:3.12@sha256:51e4011d1e89ed5ad219607b6308ca80be46ee30099dae0afc1bb9948ba9b43f AS builder
ARG AL2023_RELEASE
RUN dnf --releasever="${AL2023_RELEASE}" upgrade -y && dnf clean all
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --extra aws --no-install-project --python /var/lang/bin/python3.12
COPY . .
RUN uv sync --frozen --no-dev --extra aws --python /var/lang/bin/python3.12

FROM public.ecr.aws/lambda/python:3.12@sha256:51e4011d1e89ed5ad219607b6308ca80be46ee30099dae0afc1bb9948ba9b43f AS runtime
ARG AL2023_RELEASE
RUN dnf --releasever="${AL2023_RELEASE}" upgrade -y && dnf clean all \
    && python -m pip uninstall -y pip \
    && rm -f /usr/local/bin/aws-lambda-rie \
    && printf '%s\n' 'app:x:10001:10001:Application:/home/app:/bin/false' >> /etc/passwd \
    && printf '%s\n' 'app:x:10001:' >> /etc/group \
    && mkdir -p /home/app && chown 10001:10001 /home/app
ENV PYTHONUNBUFFERED=1 PATH="/app/.venv/bin:$PATH" HOME=/home/app
WORKDIR /app
COPY --from=builder --chown=10001:10001 /app/.venv ./.venv
COPY --from=builder --chown=10001:10001 /app/src ./src
RUN chown 10001:10001 /app
USER 10001:10001
EXPOSE 9100
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:9100/api/health', timeout=3)"
# This image runs an ECS HTTP service, not the inherited Lambda entrypoint.
ENTRYPOINT []
CMD ["uvicorn", "agora.server:app", "--host", "0.0.0.0", "--port", "9100"]
