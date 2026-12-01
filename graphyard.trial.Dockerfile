ARG GRAPHYARD_TRIAL_IMAGE
FROM ${GRAPHYARD_TRIAL_IMAGE}
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends libnss-wrapper \
    && ln -s "$(dpkg-query -L libnss-wrapper | sed -n '/\/libnss_wrapper\.so$/p')" /usr/local/lib/fairshare-nss-wrapper.so \
    && rm -rf /var/lib/apt/lists/*
USER node
