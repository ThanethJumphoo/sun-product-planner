import React from 'react';
import { toast } from 'react-hot-toast';
import { Drawer } from '../../../../components/shared/Drawer';
import { useRolesUIStore } from '../stores/ui.store';
import { RoleForm } from '../forms/RoleForm';
import { useCreateRole } from '../api/mutations';
import { CreateRoleFormValues } from '../schemas';

export function CreateRoleDrawer() {
  const { isCreateDrawerOpen, closeCreateDrawer } = useRolesUIStore();
  const { mutate: createRole, isPending } = useCreateRole();

  const handleSubmit = (values: CreateRoleFormValues) => {
    createRole(values, {
      onSuccess: () => {
        toast.success('Role created successfully');
        closeCreateDrawer();
      },
      onError: (error: any) => {
        toast.error(error?.response?.data?.message || 'Failed to create role');
      },
    });
  };

  return (
    <Drawer
      open={isCreateDrawerOpen}
      onClose={closeCreateDrawer}
      title="Create New Role"
      size="lg"
    >
      <div className="p-6">
        <RoleForm onSubmit={handleSubmit} isLoading={isPending} />
      </div>
    </Drawer>
  );
}
