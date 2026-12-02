FROM python:3.12-slim
WORKDIR /app
# 钉钉官方命令行工具 dws：工作台用一个钉钉账号本人的身份收发钉钉群消息。放在前面，版本不变时用缓存。
# 下载不了时不影响构建（钉钉功能会提示服务器上没有这个工具），其他功能照常。
ARG DWS_VERSION=1.0.70
ARG NPM_REGISTRY=https://registry.npmmirror.com
COPY scripts/install_dws.py /tmp/install_dws.py
RUN DWS_VERSION=$DWS_VERSION NPM_REGISTRY=$NPM_REGISTRY python /tmp/install_dws.py \
    || echo "dws 没装上，钉钉功能不可用（其他功能不受影响）"
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
