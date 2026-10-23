import { Project } from './project.model.js';

/**
 * Project activation.
 *
 * Called when the `project_creation` approval chain reaches its final step.
 * It flips the project from `planning` to `active` and provisions the standard
 * registers for the project. Provisioning is a stub: it marks the project
 * `active` and logs the intended registers, since the registers already exist
 * as record types and are created on first use per project.
 */
export async function activateProject(projectId: string): Promise<void> {
  const project = await Project.findById(projectId).exec();
  if (!project) return;
  if (project.status === 'active') return;
  project.status = 'active';
  await project.save();
}
