import React from 'react';
import {Badge} from './ui';

export default function CredentialStatus({connection}) {
  const state = connection?.credentialsState;
  const configured = state === 'CONFIGURED' || connection?.credentialsConfigured === true;
  return <Badge size="sm" tone={configured ? 'good' : state === 'INCOMPLETE' ? 'warn' : ''}>
    {configured ? '✓ Configurado' : state === 'INCOMPLETE' ? 'Incompleto' : state === 'NOT_CONFIGURED' ? 'Sin configurar' : 'Sin confirmar'}
  </Badge>;
}
