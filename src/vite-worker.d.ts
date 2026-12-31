declare module "livekit-client/e2ee-worker?worker" {
  const WorkerConstructor: new (options?: { name?: string }) => Worker;
  export default WorkerConstructor;
}

declare module "*?worker&url" {
  const workerUrl: string;
  export default workerUrl;
}
