FROM node:22-alpine
WORKDIR /app
COPY package.json tsconfig.json ./
COPY migrations ./migrations
COPY src ./src
RUN npm install --omit=dev
EXPOSE 4000
CMD ["npm", "run", "start"]
