# Agora 웹(Next.js 16 SSR + BFF) — App Runner 컨테이너 이미지.
# output:'standalone' 산출물을 그대로 실행해요(Amplify 미사용 → Next 버전 제약 없음).
# 실 AWS 좌표/Cognito 설정은 굽지 않고 App Runner 런타임 env로 주입해요.
# 세션 DynamoDB 쓰기는 App Runner 인스턴스 역할(SigV4)로 처리해요(자격증명 env 불필요).

# ── build ──────────────────────────────────────────────────────────────
ARG AL2023_RELEASE=2023.12.20261112
FROM public.ecr.aws/lambda/nodejs:24@sha256:be4c68f4a679e86ff3539675f27aedb3fada5bd2bbf885875c0ca7c32ac6f2bd AS builder
ARG AL2023_RELEASE
RUN dnf --releasever="${AL2023_RELEASE}" upgrade -y && dnf clean all
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# 빌드 중 getAuthConfig()가 평가돼도 터지지 않게 유효한 플레이스홀더를 줘요.
# NEXT_PUBLIC_*가 아니라 클라이언트 번들에 새지 않고, 런타임 값은 App Runner env가 덮어써요.
ENV NEXT_TELEMETRY_DISABLED=1 \
    AGORA_WEB_AUTH_MODE=cognito \
    AGORA_WEB_BASE_URL=https://placeholder.invalid \
    AGORA_API_URL=https://placeholder.invalid \
    AGORA_AUTH_COGNITO_DOMAIN=https://placeholder.invalid \
    AGORA_AUTH_COGNITO_CLIENT_ID=build-placeholder \
    AGORA_AUTH_COGNITO_USER_POOL_ID=build-placeholder \
    AGORA_AUTH_SESSION_TABLE=build-placeholder \
    AGORA_AUTH_REGION=us-east-1
RUN npm run build

# ── runtime ────────────────────────────────────────────────────────────
FROM public.ecr.aws/lambda/nodejs:24@sha256:be4c68f4a679e86ff3539675f27aedb3fada5bd2bbf885875c0ca7c32ac6f2bd AS runner
ARG AL2023_RELEASE
# ECS uses the standalone application's dependencies, so omit the Lambda SDK/runtime.
RUN dnf --releasever="${AL2023_RELEASE}" upgrade -y && dnf clean all \
    && rm -rf /var/lang/lib/node_modules/npm /var/lang/bin/npm /var/lang/bin/npx \
    && rm -rf /var/runtime \
    && rm -f /usr/local/bin/aws-lambda-rie \
    && printf '%s\n' 'app:x:10001:10001:Application:/home/app:/bin/false' >> /etc/passwd \
    && printf '%s\n' 'app:x:10001:' >> /etc/group \
    && mkdir -p /home/app && chown 10001:10001 /home/app
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    HOME=/home/app

# standalone 산출물 + 정적 자원 + public.
COPY --from=builder --chown=10001:10001 /app/.next/standalone ./
COPY --from=builder --chown=10001:10001 /app/.next/static ./.next/static
COPY --from=builder --chown=10001:10001 /app/public ./public

RUN chown -R 10001:10001 /app
USER 10001:10001
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT []
CMD ["node", "server.js"]
