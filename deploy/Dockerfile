# Always-on server for the app: clones the repo, builds it, serves it on
# port 4173 and rebuilds whenever the branch changes. See deploy/README.md.
FROM node:lts-alpine
RUN apk add --no-cache git
COPY entrypoint.sh /entrypoint.sh
# Guard against Windows line endings if the file was checked out with CRLF.
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh
EXPOSE 4173
VOLUME /data
CMD ["/entrypoint.sh"]
