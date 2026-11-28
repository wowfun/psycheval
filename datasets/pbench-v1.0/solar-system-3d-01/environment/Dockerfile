FROM python:3.12-slim

RUN pip install --no-cache-dir pillow playwright \
    && playwright install --with-deps chromium

WORKDIR /app
