import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface Deployment {
  network: string;
  chainId: number;
  proxy: string;
  implementation: string;
  contract: string;
  deployer: string;
  roles?: Record<string, string>;
  initialSupply?: string;
  deployedAt?: string;
  upgradedAt?: string;
}

const DEPLOYMENTS_DIR = path.join(import.meta.dirname, "..", "deployments");

export function deploymentPath(network: string): string {
  return path.join(DEPLOYMENTS_DIR, `${network}.json`);
}

export async function readDeployment(network: string): Promise<Deployment | undefined> {
  try {
    return JSON.parse(await readFile(deploymentPath(network), "utf8")) as Deployment;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function writeDeployment(deployment: Deployment): Promise<string> {
  await mkdir(DEPLOYMENTS_DIR, { recursive: true });
  const file = deploymentPath(deployment.network);
  await writeFile(file, `${JSON.stringify(deployment, null, 2)}\n`);
  return file;
}

/** Networks that only live for the duration of a script run, so nothing is written to disk. */
export function isEphemeral(network: string): boolean {
  return network === "default" || network === "hardhat";
}
