# 检测站只需要 Node 运行时，没有 npm install 这一步，所以镜像很小。
FROM node:22-alpine

# 以非 root 运行；数据目录要可写
RUN addgroup -g 10001 relaylens && adduser -u 10001 -G relaylens -s /bin/sh -D relaylens

WORKDIR /app
COPY package.json VERSION ./
COPY server ./server
COPY web ./web
COPY mock ./mock
COPY scripts ./scripts
COPY deploy ./deploy
COPY docs ./docs
COPY LICENSE THIRD_PARTY_NOTICES.md README.md ./

RUN mkdir -p /app/data && chown -R relaylens:relaylens /app

USER relaylens

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3210 \
    RELAYLENS_DATA=/app/data

EXPOSE 3210

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3210)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/main.mjs"]
