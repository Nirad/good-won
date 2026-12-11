FROM python:3.12-slim
WORKDIR /app
COPY autorun.py server.py index.html run.sh ./
RUN chmod +x run.sh autorun.py server.py
ENV HOST=0.0.0.0 PORT=8080 VOIPMS_POLL_SECONDS=120
EXPOSE 8080
CMD ["./run.sh"]
