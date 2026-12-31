// 静态演示模式的 socket.io-client 替代：所有事件都来自浏览器内的 demoBus。
import { on as busOn, off as busOff, emit as busEmit } from './demoBus';

export function io() {
  const subs = [];
  const socket = {
    connected: true,
    on(event, cb) {
      if (typeof cb !== 'function') return socket;
      busOn(event, cb);
      subs.push([event, cb]);
      return socket;
    },
    off(event, cb) {
      busOff(event, cb);
      return socket;
    },
    emit(event, payload) {
      // 演示前端不依赖客户端 emit；转发到总线方便调试
      busEmit(event, payload);
      return socket;
    },
    disconnect() {
      for (const [event, cb] of subs) busOff(event, cb);
      subs.length = 0;
      return socket;
    },
  };
  return socket;
}

export default io;
