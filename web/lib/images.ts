import { api } from './own-agents'

export const imagesIn = (data: DataTransfer | null): File[] =>
  [...(data?.files ?? [])].filter(f => f.type.startsWith('image/'))

/** Stores each picture where the agent can open it; answers with the paths */
export async function uploadImages(agentId: string, images: readonly File[]): Promise<string[]> {
  const paths: string[] = []
  for (const image of images) {
    const { path } = await (await api('POST', `agents/${agentId}/images`, image)).json()
    paths.push(path)
  }
  return paths
}
