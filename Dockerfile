FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates tzdata && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server/ server/
COPY web/ web/
ENV PYTHONUNBUFFERED=1 DATA_DIR=/tmp/mappamondo PORT=8765
RUN useradd -m app
USER app
EXPOSE 8765
CMD ["python3", "server/server.py"]
