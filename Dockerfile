FROM node:20-alpine
WORKDIR /app
COPY package.json server.js privacy-policy.html ./
COPY src/data/cardCatalog.js ./src/data/cardCatalog.js
COPY src/data/arenaRules.js ./src/data/arenaRules.js
COPY server/utils/moderation.js ./server/utils/moderation.js
COPY server/services/playBilling.js ./server/services/playBilling.js
COPY server/services/metaCuration.js ./server/services/metaCuration.js
COPY server/services/telemetryStats.js ./server/services/telemetryStats.js
COPY server/services/newsDesk.js ./server/services/newsDesk.js
EXPOSE 4000
CMD ["node", "server.js"]
