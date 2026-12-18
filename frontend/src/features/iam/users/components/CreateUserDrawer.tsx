'use client';

import React from 'react';
import { toast } from 'react-hot-toast';
import { Drawer } from '../../../../components/shared/Drawer';
import { UserForm } from './UserForm';
import { useUsersUIStore } from '../stores/ui.store';
import { useCreateUser } from '../api/mutations';
import { CreateUserFormValues } from '../schemas';

export function CreateUserDrawer() {
  const { isCreateDrawerOpen, closeCreateDrawer } = useUsersUIStore();
  const { mutateAsync: createUser, isPending } = useCreateUser();

  const handleSubmit = async (data: CreateUserFormValues) => {
    try {
      await createUser(data);
      toast.success('User created successfully');
      closeCreateDrawer();
    } catch (error: any) {
      toast.error(error?.response?.data?.message || 'Failed to create user');
    }
  };

  return (
    <Drawer
      open={isCreateDrawerOpen}
      onOpenChange={(open) => !open && closeCreateDrawer()}
      title="Create New User"
      description="Add a new user to the system. You must assign at least one role."
      size="md"
      preventClose // Requires confirmation if form is dirty
    >
      <UserForm
        onSubmit={handleSubmit}
        onCancel={closeCreateDrawer}
        isLoading={isPending}
      />
    </Drawer>
  );
}
