FROM registry.fedoraproject.org/fedora:45

RUN dnf -y --setopt=install_weak_deps=False install \
    gnome-shell gnome-extensions-app mutter-devkit gnome-text-editor gnome-console \
    gjs gtk4 libadwaita python3-gobject python3-babel python3-dbusmock gettext \
    glibc-langpack-en glibc-locale-source nodejs dbus-daemon mesa-dri-drivers \
    pipewire wireplumber \
    google-noto-color-emoji-fonts shadow-utils \
    && dnf clean all
ARG TEST_UID=1000
ARG TEST_GID=1000
RUN if ! getent group "$TEST_GID" >/dev/null; then groupadd --gid "$TEST_GID" tester; fi \
    && useradd --create-home --uid "$TEST_UID" --gid "$TEST_GID" tester

WORKDIR /work
ENV LIBGL_ALWAYS_SOFTWARE=1
CMD ["bash", "tests/fedora51/entry.sh", "--headless"]
