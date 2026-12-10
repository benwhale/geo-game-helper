# Always-on server for the app: clones the repo, builds it, serves it on
# port 4173 and rebuilds whenever the branch changes. See "Always on, with Docker"
# in the top-level README.md.
FROM node:lts-alpine
RUN apk add --no-cache git
COPY entrypoint.sh /entrypoint.sh
# Guard against Windows line endings if the file was checked out with CRLF.
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh
EXPOSE 4173
# Run as the image's unprivileged node user. /data is created and owned by it
# so a new named volume inherits that ownership.
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
CMD ["/entrypoint.sh"]
