#include <jni.h>
#include <android/log.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <unistd.h>

#include "node.h"

// Starts the Node.js runtime bundled in libnode.so. Node is single-start per
// process, just like the nodejs-mobile embedding runtime it is built for.
// Java sets all RIFT_* environment variables before calling this function;
// NODE_PATH and stdout/stderr redirection are handled here.
extern "C" JNIEXPORT jint JNICALL
Java_com_rift_mobile_NodeRuntime_nativeStart(
    JNIEnv *env,
    jclass /* clazz */,
    jobjectArray arguments,
    jstring nodePath,
    jstring logPath) {
  const char *node_path = env->GetStringUTFChars(nodePath, nullptr);
  if (node_path != nullptr) {
    setenv("NODE_PATH", node_path, 1);
    env->ReleaseStringUTFChars(nodePath, node_path);
  }

  const char *log_path = env->GetStringUTFChars(logPath, nullptr);
  if (log_path != nullptr) {
    int fd = open(log_path, O_CREAT | O_WRONLY | O_APPEND, 0600);
    if (fd >= 0) {
      dup2(fd, STDOUT_FILENO);
      dup2(fd, STDERR_FILENO);
      if (fd > STDERR_FILENO) close(fd);
    }
    env->ReleaseStringUTFChars(logPath, log_path);
  }
  setvbuf(stdout, nullptr, _IONBF, 0);
  setvbuf(stderr, nullptr, _IONBF, 0);

  jsize argc = env->GetArrayLength(arguments);
  if (argc <= 0) return -1;
  size_t total = 1;
  for (jsize i = 0; i < argc; i++) {
    jstring arg = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
    const char *utf = env->GetStringUTFChars(arg, nullptr);
    if (utf != nullptr) {
      total += strlen(utf) + 1;
      env->ReleaseStringUTFChars(arg, utf);
    }
    env->DeleteLocalRef(arg);
  }
  char *buffer = static_cast<char *>(calloc(total, 1));
  char **argv = static_cast<char **>(calloc(static_cast<size_t>(argc), sizeof(char *)));
  if (buffer == nullptr || argv == nullptr) {
    free(buffer);
    free(argv);
    return -1;
  }
  char *cursor = buffer;
  for (jsize i = 0; i < argc; i++) {
    jstring arg = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
    const char *utf = env->GetStringUTFChars(arg, nullptr);
    if (utf != nullptr) {
      size_t len = strlen(utf);
      memcpy(cursor, utf, len);
      argv[i] = cursor;
      cursor += len + 1;
      env->ReleaseStringUTFChars(arg, utf);
    } else {
      argv[i] = cursor;
      cursor += 1;
    }
    env->DeleteLocalRef(arg);
  }

  __android_log_print(ANDROID_LOG_INFO, "RiftNode", "Starting embedded Node runtime (%d args)", static_cast<int>(argc));
  int exit_code = node::Start(static_cast<int>(argc), argv);
  __android_log_print(ANDROID_LOG_INFO, "RiftNode", "Embedded Node runtime exited with code %d", exit_code);
  free(argv);
  free(buffer);
  return static_cast<jint>(exit_code);
}
