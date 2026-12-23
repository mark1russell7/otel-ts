/** The ports that the servers of a process got from the system, for a test that starts a server on the port 0 */
import { Server, type AddressInfo } from "node:net";

/**
 * This function calls `onPort` with the port of each TCP server of this process that listens after this call. An HTTP
 * server is a TCP server too. The function that it gives stops the calls.
 */
export const watchListens = (onPort: (port: number) => void): (() => void) => {
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (this: Server, ...args: unknown[]): Server {
    this.once("listening", () => {
      const address = this.address() as AddressInfo | string | null;
      if (address !== null && typeof address !== "string") onPort(address.port);
    });
    return Reflect.apply(listen, this, args) as Server;
  } as typeof listen;
  return () => {
    Server.prototype.listen = listen;
  };
};
