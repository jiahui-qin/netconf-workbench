/**
 * Netconf 连接错误分类工具
 *
 * 将底层 netconf-client 抛出的异常消息映射为统一的错误码和用户可读消息，
 * 避免在各处重复使用 error.message.includes(...) 进行字符串匹配。
 */

// 错误码常量
const ErrorCode = {
  CONNECTION_TIMEOUT: 'CONNECTION_TIMEOUT',
  AUTHENTICATION_FAILED: 'AUTHENTICATION_FAILED',
  CONNECTION_REFUSED: 'CONNECTION_REFUSED',
  NO_ROUTE_TO_HOST: 'NO_ROUTE_TO_HOST',
  CONNECTION_ERROR: 'CONNECTION_ERROR'
};

// 匹配规则：按出现顺序匹配，第一条命中即返回
const ERROR_RULES = [
  {
    test: (msg) => msg.includes('timeout'),
    code: ErrorCode.CONNECTION_TIMEOUT,
    message: (host, port) => `Connection timeout: Unable to reach device at ${host}:${port}`
  },
  {
    test: (msg) => msg.includes('authentication'),
    code: ErrorCode.AUTHENTICATION_FAILED,
    message: () => 'Authentication failed: Invalid username or password'
  },
  {
    test: (msg) => msg.includes('connection refused'),
    code: ErrorCode.CONNECTION_REFUSED,
    message: (host, port) => `Connection refused: No Netconf service running at ${host}:${port}`
  },
  {
    test: (msg) => msg.includes('no route to host'),
    code: ErrorCode.NO_ROUTE_TO_HOST,
    message: (host) => `No route to host: Unable to reach ${host}`
  }
];

/**
 * 根据原始错误对象分类出错误码和消息。
 *
 * @param {Error} error - 底层抛出的错误
 * @param {object} config - 设备配置 { host, port }
 * @returns {{ code: string, message: string, originalError: string }}
 */
function classifyConnectionError(error, config = {}) {
  const rawMessage = (error && error.message) ? error.message : String(error);
  const host = config.host || 'unknown';
  const port = config.port || 830;

  for (const rule of ERROR_RULES) {
    if (rule.test(rawMessage)) {
      return {
        code: rule.code,
        message: rule.message(host, port),
        originalError: rawMessage
      };
    }
  }

  return {
    code: ErrorCode.CONNECTION_ERROR,
    message: rawMessage,
    originalError: rawMessage
  };
}

module.exports = {
  ErrorCode,
  classifyConnectionError
};
